import { beforeEach, describe, expect, it } from "vitest";
import { activityStore, activityToCsv, clearActivity, logActivity } from "./activity";

const entry = (path: string) => ({ time: "2026-12-18T10:00:00.000Z", method: "GET", path, status: 200, ok: true, ms: 12 });

beforeEach(() => clearActivity());

describe("activity log", () => {
  it("assigns increasing ids and lists newest first", () => {
    logActivity(entry("/a"));
    logActivity(entry("/b"));
    const [first, second] = activityStore.get();
    expect(first!.path).toBe("/b");
    expect(second!.path).toBe("/a");
    expect(first!.id).toBeGreaterThan(second!.id);
  });

  it("keeps at most 5,000 entries", () => {
    for (let i = 0; i < 5001; i++) logActivity(entry(`/${i}`));
    expect(activityStore.get()).toHaveLength(5000);
    expect(activityStore.get()[0]!.path).toBe("/5000");
  });

  it("exports CSV with quoting", () => {
    logActivity({ ...entry("/x"), ok: false, status: 400, error: 'Bad "thing", again\nline' });
    expect(activityToCsv(activityStore.get())).toBe(
      "time,method,path,status,ok,ms,error\n" +
        '2026-12-18T10:00:00.000Z,GET,/x,400,false,12,"Bad ""thing"", again\nline"\n',
    );
  });

  it("writes an empty status for calls that never got an answer", () => {
    logActivity({ ...entry("/y"), status: null, ok: false, error: "network" });
    expect(activityToCsv(activityStore.get())).toContain("GET,/y,,false,12,network");
  });
});
