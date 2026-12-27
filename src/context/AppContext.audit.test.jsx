import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, act } from '@testing-library/react'
import React from 'react'
import { AppProvider, useApp } from './AppContext'
import * as github from '../services/github'

vi.mock('../services/cache', () => ({
  loadAnalysis: vi.fn().mockResolvedValue(null),
  saveAnalysis: vi.fn().mockResolvedValue(true),
}))

vi.mock('../services/github', () => ({
  resolveOrg: vi.fn(),
  fetchRepos: vi.fn(),
  fetchContributors: vi.fn(),
  fetchIssues: vi.fn(),
  fetchRateLimit: vi.fn(),
  fetchPulls: vi.fn(),
}))

let app
function Probe() {
  app = useApp()
  return null
}

function deferred() {
  let resolve
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}

// Holds every issue/pull request open until the test releases it, per org.
let pending
const hold = org => {
  const request = deferred()
  ;(pending[org] ??= []).push(request)
  return request.promise
}
const release = async org => {
  await act(async () => {
    pending[org].splice(0).forEach(r => r.resolve([]))
  })
}

const explore = async org => {
  await act(async () => { await app.explore([org]) })
}
const start = async run => {
  await act(async () => { app[run]() })
}

const AUDITS = [
  ['runAudit', true, false],
  ['runGovernanceAnalysis', true, false],
  ['runAdvanceAnalytics', false, true],
  ['runFullAnalytics', true, true],
]

describe('AppContext audits and model replacement', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    localStorage.clear()
    localStorage.setItem('oe_pat', 'test-pat-token')
    pending = {}
    github.resolveOrg.mockImplementation(async name => ({ login: name, public_repos: 1 }))
    github.fetchRepos.mockImplementation(async org => [{ name: 'repo', orgLogin: org }])
    github.fetchContributors.mockResolvedValue([{ login: 'dev', contributions: 1 }])
    github.fetchIssues.mockImplementation(hold)
    github.fetchPulls.mockImplementation(hold)

    await act(async () => { render(<AppProvider><Probe /></AppProvider>) })
    await explore('org-a')
  })

  it.each(AUDITS)('%s publishes results for the model it audited', async (run, issues, pulls) => {
    await start(run)
    await release('org-a')

    expect(Object.keys(app.issuesData)).toEqual(issues ? ['org-a/repo'] : [])
    expect(Object.keys(app.pullsData)).toEqual(pulls ? ['org-a/repo'] : [])
    expect(app.auditComplete).toBe(issues)
    expect(app.advanceAnalyticsComplete).toBe(pulls)
    expect(app.govLoading).toBe(false)
    expect(app.advanceAnalyticsLoading).toBe(false)
  })

  it.each(AUDITS)('%s discards results once the model is replaced', async (run, issues, pulls) => {
    const auditedModel = app.model
    await start(run)
    // Guard against a vacuous pass: the audit must really be in flight.
    expect(github.fetchIssues).toHaveBeenCalledTimes(issues ? 1 : 0)
    expect(github.fetchPulls).toHaveBeenCalledTimes(pulls ? 1 : 0)

    await explore('org-b')
    const successor = app.model
    expect(successor).not.toBeNull()
    expect(successor).not.toBe(auditedModel)
    const busyBeforeRelease = [app.govLoading, app.advanceAnalyticsLoading]

    await release('org-a')

    expect(app.model).toBe(successor)
    expect(app.issuesData).toEqual({})
    expect(app.pullsData).toEqual({})
    expect(app.auditComplete).toBe(false)
    expect(app.advanceAnalyticsComplete).toBe(false)
    // The old run must not leave the successor's controls locked.
    expect(busyBeforeRelease).toEqual([false, false])
  })

  it('a stale run does not overwrite or unlock the successor run', async () => {
    await start('runFullAnalytics')
    await explore('org-b')
    await start('runFullAnalytics')
    expect(pending['org-b']).toHaveLength(2)

    await release('org-a')

    expect(app.issuesData).toEqual({})
    expect(app.pullsData).toEqual({})
    expect(app.auditComplete).toBe(false)
    expect(app.advanceAnalyticsComplete).toBe(false)
    expect(app.govLoading).toBe(true)
    expect(app.advanceAnalyticsLoading).toBe(true)

    await release('org-b')

    expect(Object.keys(app.issuesData)).toEqual(['org-b/repo'])
    expect(Object.keys(app.pullsData)).toEqual(['org-b/repo'])
    expect(app.auditComplete).toBe(true)
    expect(app.advanceAnalyticsComplete).toBe(true)
    expect(app.govLoading).toBe(false)
    expect(app.advanceAnalyticsLoading).toBe(false)
  })

  it.each(AUDITS.slice(1))('%s stays busy while it explores first', async (run, issues, pulls) => {
    // Without a PAT the model is partial, so the run re-explores before auditing.
    await act(async () => { await app.savePat('') })
    await explore('org-a')
    const gate = deferred()
    github.resolveOrg.mockImplementationOnce(() => gate.promise)

    await start(run)

    expect(app.govLoading).toBe(issues)
    expect(app.advanceAnalyticsLoading).toBe(pulls)

    await act(async () => { gate.resolve({ login: 'org-a', public_repos: 1 }) })
    await release('org-a')

    expect(Object.keys(app.issuesData)).toEqual(issues ? ['org-a/repo'] : [])
    expect(Object.keys(app.pullsData)).toEqual(pulls ? ['org-a/repo'] : [])
    expect(app.govLoading).toBe(false)
    expect(app.advanceAnalyticsLoading).toBe(false)
  })
})
