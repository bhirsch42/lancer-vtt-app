import { GlobalRegistrator } from "@happy-dom/global-registrator";
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();

import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { readViewPref, VIEW_PREF_KEYS, writeViewPref } from "./viewPrefs";

afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});

beforeEach(() => localStorage.clear());

describe("view preferences", () => {
  test("off when nothing is stored, or anything but \"1\"", () => {
    expect(readViewPref(VIEW_PREF_KEYS.mapKey)).toBe(false);
    localStorage.setItem(VIEW_PREF_KEYS.mapKey, "yes");
    expect(readViewPref(VIEW_PREF_KEYS.mapKey)).toBe(false);
  });

  test("a write round-trips per key", () => {
    writeViewPref(VIEW_PREF_KEYS.mapKey, true);
    expect(readViewPref(VIEW_PREF_KEYS.mapKey)).toBe(true);
    expect(readViewPref(VIEW_PREF_KEYS.grid)).toBe(false);
    writeViewPref(VIEW_PREF_KEYS.mapKey, false);
    expect(readViewPref(VIEW_PREF_KEYS.mapKey)).toBe(false);
  });

  // The Grid row adopts the interim PLAY Grid button's key, so a viewer's earlier choice carries over.
  test("the grid row keeps the interim toggle's storage key", () => {
    expect(VIEW_PREF_KEYS.grid).toBe("lvtt.playGrid");
  });
});
