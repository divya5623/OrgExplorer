import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

// Node 25+ defines its own `localStorage` global, which is unusable without
// --localstorage-file and keeps Vitest from installing jsdom's. Point the global
// back at jsdom's storage. defineProperty avoids reading Node's getter, which warns.
if (globalThis.jsdom) {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: globalThis.jsdom.window.localStorage,
  });
}

afterEach(() => {
  cleanup();
});
