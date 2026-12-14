import { describe, expect, it } from "vitest";
import type { SmtpIdentity } from "../../../platform/tauri/bindings";
import {
  emptyForm,
  formFrom,
  needsNewPassword,
  serverLine,
  toInput,
  withEmail,
  withSecurity,
} from "./smtpAddresses";

const saved: SmtpIdentity = {
  id: 7,
  accountId: 1,
  email: "maya@studio.example",
  name: "Maya Chen",
  replyTo: null,
  host: "smtp.studio.example",
  port: 587,
  security: "starttls",
  username: "maya",
  isDefault: true,
};

function filled() {
  return {
    ...withEmail(emptyForm(), "maya@studio.example"),
    host: "smtp.studio.example",
    password: "pa55word",
  };
}

describe("the mail server form", () => {
  it("moves the port with the encryption unless one was typed", () => {
    const form = emptyForm();
    expect(form.port).toBe("465");
    expect(withSecurity(form, "starttls").port).toBe("587");
    expect(withSecurity({ ...form, port: "" }, "tls").port).toBe("465");
    expect(withSecurity({ ...form, port: "2525" }, "starttls").port).toBe("2525");
  });

  it("fills the user name from the address until it's changed", () => {
    let form = withEmail(emptyForm(), "maya@studio.example");
    expect(form.username).toBe("maya@studio.example");
    form = withEmail({ ...form, username: "maya" }, "hello@studio.example");
    expect(form.username).toBe("maya");
  });

  it("fills the name from the address until it's changed", () => {
    let form = withEmail(emptyForm(), "maya@studio.example");
    expect(form.name).toBe("maya@studio.example");
    form = withEmail(form, "hello@studio.example");
    expect(form.name).toBe("hello@studio.example");
    form = withEmail({ ...form, name: "Maya Chen" }, "maya@studio.example");
    expect(form.name).toBe("Maya Chen");
  });

  it("asks for the password again only for another server or user name", () => {
    const form = formFrom(saved);
    expect(needsNewPassword(form, null)).toBe(false);
    expect(needsNewPassword(form, saved)).toBe(false);
    expect(needsNewPassword({ ...form, port: "465", security: "tls" }, saved)).toBe(false);
    expect(needsNewPassword({ ...form, host: "SMTP.studio.example" }, saved)).toBe(false);
    expect(needsNewPassword({ ...form, host: "mail.studio.example" }, saved)).toBe(true);
    expect(needsNewPassword({ ...form, username: "maya2" }, saved)).toBe(true);
    expect(needsNewPassword({ ...form, username: "maya2", password: "x" }, saved)).toBe(false);
  });

  it("says what's missing before asking Rust", () => {
    const problem = (over: object, id: number | null = null) => {
      const r = toInput({ ...filled(), ...over }, 1, id);
      return "problem" in r ? r.problem : null;
    };
    expect(problem({})).toBeNull();
    expect(problem({ email: " " })).toMatch(/address/);
    expect(problem({ email: "smtp.example.com" })).toMatch(/name@example.com/);
    expect(problem({ host: "" })).toMatch(/server/);
    expect(problem({ port: "0" })).toMatch(/port/);
    expect(problem({ port: "70000" })).toMatch(/port/);
    expect(problem({ port: "4.5" })).toMatch(/port/);
    expect(problem({ username: "" })).toMatch(/user name/);
    expect(problem({ password: "" })).toMatch(/password/);
    // An edit keeps the saved password.
    expect(problem({ password: "" }, 7)).toBeNull();
  });

  it("sends trimmed values, empty ones as nothing", () => {
    const r = toInput(
      { ...filled(), name: "  ", replyTo: " ", host: " smtp.studio.example " },
      1,
      null,
    );
    expect("input" in r && r.input).toMatchObject({
      id: null,
      accountId: 1,
      name: null,
      replyTo: null,
      host: "smtp.studio.example",
      port: 465,
      security: "tls",
      password: "pa55word",
    });
  });

  it("opens a saved address with the password left empty", () => {
    const form = formFrom(saved);
    expect(form).toMatchObject({
      port: "587",
      security: "starttls",
      password: "",
      isDefault: true,
    });
    const r = toInput(form, 1, 7);
    expect("input" in r && r.input.password).toBeNull();
  });

  it("describes a saved address's server", () => {
    expect(serverLine(saved)).toBe("smtp.studio.example · 587 · STARTTLS");
  });
});
