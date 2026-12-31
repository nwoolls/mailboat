import { describe, expect, it } from "vitest";
import { APP_NAME } from "../../../shared/lib/brand";
import { supportBody } from "./support";

describe("supportBody", () => {
  it("has the version and system under empty lines to write on", () => {
    expect(supportBody("1.2.3", "linux")).toBe(`<p></p><p></p><p>${APP_NAME} 1.2.3 on Linux</p>`);
  });

  it("leaves out a version that isn't known yet", () => {
    expect(supportBody(undefined, "mac")).toBe(`<p></p><p></p><p>${APP_NAME} on macOS</p>`);
  });
});
