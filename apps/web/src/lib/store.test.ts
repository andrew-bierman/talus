import { describe, expect, test } from "bun:test";
import { createValueStore } from "./store";

describe("createValueStore", () => {
  test("notifies subscribers only when the value changes", () => {
    const store = createValueStore<[number, number] | null>(null);
    let notifications = 0;
    const unsubscribe = store.subscribe(() => notifications++);

    expect(store.get()).toBeNull();
    store.set(null);
    expect(notifications).toBe(0);

    store.set([1, 2]);
    expect(store.get()).toEqual([1, 2]);
    expect(notifications).toBe(1);

    store.set([1, 2]);
    expect(notifications).toBe(2);

    unsubscribe();
    store.set([3, 4]);
    expect(notifications).toBe(2);
  });

  test("a listener can unsubscribe itself during notification", () => {
    const store = createValueStore(0);
    const calls: string[] = [];
    const releaseFirst = store.subscribe(() => {
      calls.push("first");
      releaseFirst();
    });
    store.subscribe(() => calls.push("second"));

    store.set(1);
    expect(calls).toEqual(["first", "second"]);

    store.set(2);
    expect(calls).toEqual(["first", "second", "second"]);
  });
});
