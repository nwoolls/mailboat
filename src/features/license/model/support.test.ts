import { describe, expect, it } from "vitest";
import { APP_NAME, SUPPORT_EMAIL } from "../../../shared/lib/brand";
import { supportEmail } from "./support";

describe("supportEmail", () => {
  it("goes to the support address, with the version and system under the space to write", () => {
    expect(supportEmail("1.2.3", "linux")).toEqual({
      to: [SUPPORT_EMAIL],
      cc: [],
      bcc: [],
      subject: "",
      body: `\n\n${APP_NAME} 1.2.3 on Linux`,
    });
  });

  it("leaves out a version that isn't known yet", () => {
    expect(supportEmail(undefined, "mac").body).toBe(`\n\n${APP_NAME} on macOS`);
  });
});
