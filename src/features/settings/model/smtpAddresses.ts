import type {
  AccountId,
  Security,
  SmtpIdentity,
  SmtpIdentityInput,
} from "../../../platform/tauri/bindings";

/**
 * The form for an address sent through its own mail server (Settings →
 * Accounts). Rust checks everything again; these checks only say early
 * what's missing.
 */
export type SmtpForm = {
  email: string;
  name: string;
  replyTo: string;
  host: string;
  /** As typed, so the field can be empty while it's edited. */
  port: string;
  security: Security;
  username: string;
  /** Empty when editing keeps the saved password. */
  password: string;
  isDefault: boolean;
};

const DEFAULT_PORT: Record<Security, string> = { tls: "465", starttls: "587" };

export const SECURITY_LABEL: Record<Security, string> = { tls: "TLS", starttls: "STARTTLS" };

export function emptyForm(): SmtpForm {
  return {
    email: "",
    name: "",
    replyTo: "",
    host: "",
    port: DEFAULT_PORT.tls,
    security: "tls",
    username: "",
    password: "",
    isDefault: false,
  };
}

export function formFrom(saved: SmtpIdentity): SmtpForm {
  return {
    email: saved.email,
    name: saved.name ?? "",
    replyTo: saved.replyTo ?? "",
    host: saved.host,
    port: String(saved.port),
    security: saved.security,
    username: saved.username,
    password: "",
    isDefault: saved.isDefault,
  };
}

/**
 * Changes the encryption. A port left empty or at the other kind's usual
 * port follows to this kind's usual one; one typed by hand stays.
 */
export function withSecurity(form: SmtpForm, security: Security): SmtpForm {
  const usual = Object.values(DEFAULT_PORT);
  const port =
    form.port.trim() === "" || usual.includes(form.port.trim())
      ? DEFAULT_PORT[security]
      : form.port;
  return { ...form, security, port };
}

/**
 * The name and the user name start as the address (the user name most
 * servers want is the address itself): each follows the address while it's
 * empty or still matches it.
 */
export function withEmail(form: SmtpForm, email: string): SmtpForm {
  const follow = (field: string) => (field === "" || field === form.email ? email : field);
  return { ...form, email, name: follow(form.name), username: follow(form.username) };
}

/**
 * Whether an edit needs the password typed again: the saved one is kept only
 * for the same server and user name (Rust checks the same).
 */
export function needsNewPassword(form: SmtpForm, saved: SmtpIdentity | null): boolean {
  if (!saved || form.password) return false;
  return (
    form.host.trim().toLowerCase() !== saved.host.toLowerCase() ||
    form.username.trim() !== saved.username
  );
}

/** What Rust gets, or what to fix first. */
export function toInput(
  form: SmtpForm,
  accountId: AccountId,
  id: number | null,
): { input: SmtpIdentityInput } | { problem: string } {
  const port = Number(form.port.trim());
  if (!/^[^@\s]+@[^@\s]+$/.test(form.email.trim()))
    return { problem: "Enter the email address to send from, such as name@example.com." };
  if (!form.host.trim()) return { problem: "Enter the mail server’s name." };
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    return { problem: "Enter the mail server’s port, such as 465 or 587." };
  if (!form.username.trim()) return { problem: "Enter the user name for the mail server." };
  if (id === null && !form.password) return { problem: "Enter the password for the mail server." };
  return {
    input: {
      id,
      accountId,
      email: form.email.trim(),
      name: form.name.trim() || null,
      replyTo: form.replyTo.trim() || null,
      host: form.host.trim(),
      port,
      security: form.security,
      username: form.username.trim(),
      password: form.password || null,
      isDefault: form.isDefault,
    },
  };
}

/** The line under an address: its server, port and encryption. */
export function serverLine(saved: SmtpIdentity): string {
  return `${saved.host} · ${saved.port} · ${SECURITY_LABEL[saved.security]}`;
}
