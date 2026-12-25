import { describe, expect, test } from "bun:test";
import { chooseSimulator, type SimctlDevices } from "./select-simulator";

const RUNTIME = "com.apple.CoreSimulator.SimRuntime.";
const device = (name: string, isAvailable = true) => ({ name, udid: `udid-${name}`, isAvailable });

// Mirrors the xcode-27 runner image: iOS 27.1 ships only the foldable iPhone.
const runner: SimctlDevices = {
  devices: {
    [`${RUNTIME}iOS-27-0`]: [device("iPhone 17"), device("iPhone 18 Pro")],
    [`${RUNTIME}iOS-27-1`]: [device("iPhone Duo")],
    [`${RUNTIME}iOS-27-2`]: [device("iPad (A16)"), device("iPhone 18 Pro"), device("iPhone 17"), device("iPhone Duo")],
    [`${RUNTIME}watchOS-27-2`]: [device("Apple Watch Series 11 (46mm)")],
  },
};

describe("chooseSimulator", () => {
  test("prefers the standard iPhone on the newest runtime", () => {
    expect(chooseSimulator(runner, "27.2\n")).toEqual({ udid: "udid-iPhone 17", name: "iPhone 17", runtime: "iOS 27.2" });
  });

  test("ignores runtimes newer than the SDK and passes over a foldable-only runtime", () => {
    expect(chooseSimulator(runner, "27.1").runtime).toBe("iOS 27.0");
  });

  test("falls back to whichever iPhone is installed", () => {
    const pro = { devices: { [`${RUNTIME}iOS-28-0`]: [device("iPhone 19 Pro"), device("iPhone 19", false)] } };
    expect(chooseSimulator(pro, "28.0").name).toBe("iPhone 19 Pro");
    const duo = { devices: { [`${RUNTIME}iOS-27-1`]: [device("iPhone Duo")] } };
    expect(chooseSimulator(duo, "27.1").name).toBe("iPhone Duo");
  });

  test("fails when no iPhone can be used", () => {
    expect(() => chooseSimulator({ devices: { [`${RUNTIME}iOS-27-2`]: [device("iPad (A16)")] } }, "27.2")).toThrow(/No available iPhone/);
    expect(() => chooseSimulator(runner, "unknown")).toThrow(/SDK version/);
  });
});
