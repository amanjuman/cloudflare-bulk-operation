import { describe, expect, it } from "vitest";
import app from "../index";
import { makeEnv, req, SAME_ORIGIN } from "./helpers";

describe("worker routing", () => {
  it("answers unknown /api routes with a 404 envelope", async () => {
    const res = await app.fetch(req("/api/nope", { headers: SAME_ORIGIN }), makeEnv());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      success: false,
      errors: [{ code: "not_found", message: "Not found" }],
      messages: [],
      result: null,
    });
  });

  it("serves everything else from static assets", async () => {
    const res = await app.fetch(req("/"), makeEnv());
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<html></html>");
  });
});
