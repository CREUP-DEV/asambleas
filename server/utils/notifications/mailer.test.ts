import { beforeEach, describe, expect, it, vi } from "vitest";

const sendMail = vi.fn(async (..._args: unknown[]) => ({}));
const close = vi.fn();
const createTransport = vi.fn((..._args: unknown[]) => ({ sendMail, close }));
let loads = 0;

vi.mock("nodemailer", () => {
  loads += 1;
  return { createTransport };
});

const { closeMailer, sendEmail } = await import("./mailer");

const config = {
  host: "smtp.example",
  port: 587,
  secure: false,
  user: null,
  pass: null,
  fromEmail: "asambleas@creup.example",
  fromName: "CREUP Asambleas",
};
const email = {
  to: "ana@creup.example",
  subject: "S",
  html: "<p>H</p>",
  text: "H",
};

describe("the mailer's transport", () => {
  beforeEach(() => {
    closeMailer();
    vi.clearAllMocks();
  });

  it("loads nodemailer with the first email, not with the module", async () => {
    // Importing mailer.ts (as the boot plugin does) left it unloaded.
    expect(loads).toBe(0);
    await sendEmail(config, email);
    expect(loads).toBe(1);
    expect(sendMail).toHaveBeenCalledOnce();
  });

  it("shares one transporter between sends that load it together", async () => {
    await Promise.all([sendEmail(config, email), sendEmail(config, email)]);
    expect(createTransport).toHaveBeenCalledOnce();
    expect(sendMail).toHaveBeenCalledTimes(2);
  });

  it("closes the pool, and a later email opens another", async () => {
    await sendEmail(config, email);
    closeMailer();
    expect(close).toHaveBeenCalledOnce();
    closeMailer();
    expect(close).toHaveBeenCalledOnce();
    await sendEmail(config, email);
    expect(createTransport).toHaveBeenCalledTimes(2);
  });
});
