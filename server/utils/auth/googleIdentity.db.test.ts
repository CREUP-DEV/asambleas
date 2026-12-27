import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { and, eq, inArray } from "drizzle-orm";
import { createEvent, toWebHandler, createApp, type H3Event } from "h3";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { AUDIT_ACTIONS } from "~~/shared/constants/activity";
import type { IdentityResolution } from "~~/shared/constants/identity";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import { describeDb, useScratchData } from "../../testing/db";
import { signInWithGoogle } from "../../testing/googleSignIn";
import type { AdminCaller } from "./rbac";

/**
 * Who a Google account is, on a real database: better-auth's own callback,
 * its adapter and our gates, with only Google faked (googleIdentity.ts,
 * identityConflicts.ts, accountSessions.ts).
 */
const TOKEN = "service-token-service-token-service-token";
const INITIAL_ADMIN = "initial-admin@example.test";

describeDb("the Google identity, on the database", () => {
  const data = useScratchData();
  let db: (typeof import("../../db"))["db"];
  let schema: typeof import("../../db/schema");
  let auth: (typeof import("./auth"))["auth"];
  let requireUser: (typeof import("./requireAuth"))["getAuthUserWithRole"];
  let conflicts: typeof import("./identityConflicts");
  let revoke: (typeof import("../../api/internal/sessions/revoke.post"))["default"];

  // Before each import and each test: Vitest drops the stubs after every one.
  // The Intranet is already unset for every test (networkGuard.ts).
  const stubEnvironment = () => {
    vi.stubEnv("APP_SECRET", "test-secret-test-secret-test-secret");
    vi.stubEnv("GOOGLE_CLIENT_ID", "client-id");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "client-secret");
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
    vi.stubEnv("SESSION_REVOKE_TOKEN", TOKEN);
    vi.stubEnv("INITIAL_ADMIN_EMAIL", INITIAL_ADMIN);
  };

  beforeAll(async () => {
    stubEnvironment();
    ({ db } = await import("../../db"));
    schema = await import("../../db/schema");
    ({ auth } = await import("./auth"));
    ({ getAuthUserWithRole: requireUser } = await import("./requireAuth"));
    conflicts = await import("./identityConflicts");
    revoke = (await import("../../api/internal/sessions/revoke.post")).default;
  }, 60_000);

  let seq = 0;
  let sub: string;
  let otherSub: string;
  let email: string;
  beforeEach(() => {
    stubEnvironment();
    seq += 1;
    const base = `${Date.now()}${seq}`;
    sub = `1${base}`;
    otherSub = `2${base}`;
    email = `office-${base}@example.test`;
  });
  afterEach(async () => {
    // Every account a test signed in goes with the scratch rows.
    const rows = await db
      .select({ id: schema.accounts.userId })
      .from(schema.accounts)
      .where(inArray(schema.accounts.accountId, [sub, otherSub]));
    for (const { id } of rows) {
      if (!data.userIds.includes(id)) data.userIds.push(id);
    }
  });

  const signIn = (googleSub: string, address = email, name?: string) =>
    signInWithGoogle(auth, { sub: googleSub, email: address, name });
  const userOf = async (googleSub: string) => {
    const [row] = await db
      .select({ user: schema.users })
      .from(schema.users)
      .innerJoin(schema.accounts, eq(schema.accounts.userId, schema.users.id))
      .where(eq(schema.accounts.accountId, googleSub));
    return row?.user;
  };
  const sessionsOf = (userId: string) =>
    db
      .select({ id: schema.sessions.id })
      .from(schema.sessions)
      .where(eq(schema.sessions.userId, userId));
  const conflictsOf = (userId: string) =>
    db
      .select()
      .from(schema.identityConflicts)
      .where(eq(schema.identityConflicts.userId, userId));
  const auditOf = async (userId: string, action: string) =>
    db
      .select()
      .from(schema.auditLog)
      .where(
        and(
          eq(schema.auditLog.targetId, userId),
          eq(schema.auditLog.action, action),
        ),
      );
  const giveRole = async (userId: string, name: string) => {
    const [role] = await db
      .select({ id: schema.roles.id })
      .from(schema.roles)
      .where(eq(schema.roles.name, name));
    await db
      .update(schema.users)
      .set({ roleId: role!.id })
      .where(eq(schema.users.id, userId));
  };

  function eventWith(cookie: string | null = null): H3Event {
    const req = new IncomingMessage(new Socket());
    req.method = "GET";
    req.url = "/api/me";
    if (cookie) req.headers.cookie = cookie;
    return createEvent(req, new ServerResponse(req));
  }
  const statusWith = async (cookie: string | null): Promise<number> => {
    try {
      return (await requireUser(eventWith(cookie))) ? 200 : 401;
    } catch (error) {
      return (error as { statusCode: number }).statusCode;
    }
  };
  const callerFrom = async (
    roleName: string,
    overrides: Partial<AdminCaller> = {},
  ): Promise<AdminCaller> => {
    const user = await data.user();
    const admin = roleName === SYSTEM_ROLES.ADMIN;
    return {
      session: { user: { id: user.id }, session: { id: "s" } },
      admin,
      user: { id: user.id, role: { id: "r", name: roleName } },
      permissions: Object.values(PERMISSION_KEYS),
      impersonation: null,
      actor: {},
      ...overrides,
    } as unknown as AdminCaller;
  };
  const resolve = async (
    id: string,
    resolution: IdentityResolution,
    caller?: AdminCaller,
  ) =>
    conflicts.resolveIdentityConflict(
      eventWith(),
      caller ?? (await callerFrom(SYSTEM_ROLES.ADMIN)),
      id,
      resolution,
    );
  /** `email` taken by `otherSub` while `sub`'s user holds it. */
  const makeConflict = async () => {
    const { cookie } = await signIn(sub, email, "Holder");
    const holder = (await userOf(sub))!;
    expect((await signIn(otherSub)).error).toBe("identity_conflict");
    const [conflict] = await conflictsOf(holder.id);
    return { cookie, holder, conflict: conflict! };
  };
  const callRevoke = (googleSub: string) => {
    const app = createApp();
    app.use("/", revoke);
    return toWebHandler(app)(
      new Request("http://localhost/", {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ google_sub: googleSub }),
      }),
    );
  };

  it("follows an account renamed in Google, address and name", async () => {
    await signIn(sub, email, "Old name");
    const user = (await userOf(sub))!;
    const renamed = `renamed-${email}`;
    const { error, cookie } = await signIn(sub, renamed, "New name");
    expect(error).toBeNull();
    expect(await statusWith(cookie)).toBe(200);
    expect(await userOf(sub)).toMatchObject({
      id: user.id,
      email: renamed,
      name: "New name",
    });

    // The address it left is free for another account.
    expect((await signIn(otherSub, email)).error).toBeNull();
    expect((await userOf(otherSub))!.id).not.toBe(user.id);
  });

  it("refuses an unverified address and leaves nothing behind", async () => {
    const { error } = await signInWithGoogle(auth, {
      sub,
      email,
      emailVerified: false,
    });
    expect(error).toBe("sign_in_unavailable");
    expect(await userOf(sub)).toBeUndefined();
  });

  it("refuses an address that belongs to another Google account, and says so once", async () => {
    const { cookie, holder, conflict } = await makeConflict();
    await signIn(otherSub);
    expect(await conflictsOf(holder.id)).toHaveLength(1);
    expect(conflict).toMatchObject({ email, googleSub: otherSub });
    expect(
      await auditOf(holder.id, AUDIT_ACTIONS.USER_IDENTITY_CONFLICT),
    ).toMatchObject([{ source: "auth", actorUserId: null, after: null }]);
    // The holder keeps its session and its data; the other one has no user.
    expect(await statusWith(cookie)).toBe(200);
    expect(await userOf(otherSub)).toBeUndefined();

    const listed = await conflicts.listIdentityConflicts();
    expect(listed.find((item) => item.id === conflict.id)).toEqual({
      id: conflict.id,
      email,
      createdAt: conflict.createdAt.toISOString(),
      user: { id: holder.id, name: "Holder", roleName: expect.anything() },
      canRelink: true,
    });
  });

  it("refuses an account renamed to an address in use, which cannot be relinked", async () => {
    await signIn(sub, email);
    await signIn(otherSub, `second-${email}`);
    expect((await signIn(otherSub, email)).error).toBe("identity_conflict");
    const holder = (await userOf(sub))!;
    const [conflict] = await conflictsOf(holder.id);
    const listed = await conflicts.listIdentityConflicts();
    expect(listed.find((item) => item.id === conflict!.id)?.canRelink).toBe(
      false,
    );
    await expect(resolve(conflict!.id, "same_account")).rejects.toMatchObject({
      statusCode: 409,
    });
    expect((await userOf(sub))!.email).toBe(email);
  });

  it("«same_account» gives the user the new Google account, with everything it had", async () => {
    const { cookie, holder, conflict } = await makeConflict();
    await giveRole(holder.id, SYSTEM_ROLES.MODERADOR);
    await resolve(conflict.id, "same_account");

    // Signed out at once, whatever its cookie cache says.
    expect(await statusWith(cookie)).toBe(401);
    expect(await conflictsOf(holder.id)).toEqual([]);
    expect(
      await auditOf(holder.id, AUDIT_ACTIONS.USER_IDENTITY_RELINKED),
    ).toMatchObject([
      { source: "user", after: { sessionsEnded: 1, impersonationsEnded: 0 } },
    ]);
    const again = await signIn(otherSub);
    expect(again.error).toBeNull();
    expect(await statusWith(again.cookie)).toBe(200);
    expect(await userOf(otherSub)).toMatchObject({ id: holder.id, email });
    // The account that is gone no longer opens it.
    expect((await signIn(sub)).error).toBe("identity_conflict");
    await expect(resolve(conflict.id, "same_account")).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("«other_account» frees the address and leaves the user without access", async () => {
    const { cookie, holder, conflict } = await makeConflict();
    await giveRole(holder.id, SYSTEM_ROLES.MODERADOR);
    await resolve(conflict.id, "other_account");

    expect(await statusWith(cookie)).toBe(401);
    expect(await userOf(sub)).toMatchObject({
      id: holder.id,
      name: "Holder",
      email: `retirado+${holder.id}@invalid`,
      roleId: null,
      memberId: null,
    });
    expect(
      await auditOf(holder.id, AUDIT_ACTIONS.USER_IDENTITY_RETIRED),
    ).toMatchObject([{ before: { roleName: SYSTEM_ROLES.MODERADOR } }]);
    const next = await signIn(otherSub);
    expect(next.error).toBeNull();
    const user = (await userOf(otherSub))!;
    expect(user.id).not.toBe(holder.id);
    expect(user.email).toBe(email);
  });

  it("lets only who may give the role decide", async () => {
    const { holder, conflict } = await makeConflict();
    const refused = { statusCode: 403 };
    const secretariat = await callerFrom(SYSTEM_ROLES.SECRETARIA);
    for (const role of [SYSTEM_ROLES.ADMIN, SYSTEM_ROLES.PRESIDENCIA]) {
      await giveRole(holder.id, role);
      await expect(
        resolve(conflict.id, "same_account", secretariat),
      ).rejects.toMatchObject(refused);
    }
    await giveRole(holder.id, SYSTEM_ROLES.MODERADOR);
    await expect(
      resolve(conflict.id, "other_account", {
        ...secretariat,
        user: { ...secretariat.user, id: holder.id },
      }),
    ).rejects.toMatchObject(refused);
    await expect(
      resolve(conflict.id, "other_account", {
        ...secretariat,
        permissions: [PERMISSION_KEYS.USER_MANAGE_ROLES],
      }),
    ).rejects.toMatchObject(refused);
    expect(await conflictsOf(holder.id)).toHaveLength(1);
    await resolve(conflict.id, "same_account", secretariat);
    expect(await conflictsOf(holder.id)).toEqual([]);
  });

  it("closes the notice when its user comes back with the same address", async () => {
    const { holder, conflict } = await makeConflict();
    expect((await signIn(sub)).error).toBeNull();
    expect(await conflictsOf(holder.id)).toEqual([]);
    for (const resolution of ["same_account", "other_account"] as const) {
      await expect(resolve(conflict.id, resolution)).rejects.toMatchObject({
        statusCode: 404,
      });
    }
    expect(await userOf(sub)).toMatchObject({ id: holder.id, email });
  });

  it("closes the notice when its user comes back with another address", async () => {
    const { holder } = await makeConflict();
    expect((await signIn(sub, `renamed-${email}`)).error).toBeNull();
    expect(await conflictsOf(holder.id)).toEqual([]);
    expect((await signIn(otherSub)).error).toBeNull();
  });

  it("shows a second attempt of the same account with another address", async () => {
    const { holder, conflict } = await makeConflict();
    const renamed = `renamed-${email}`;
    // As a user whose address changed without signing in here again.
    await db
      .update(schema.users)
      .set({ email: renamed })
      .where(eq(schema.users.id, holder.id));
    const listed = async () =>
      (await conflicts.listIdentityConflicts()).filter(
        (item) => item.user.id === holder.id,
      );
    expect(await listed()).toEqual([]);

    expect((await signIn(otherSub, renamed)).error).toBe("identity_conflict");
    const [shown] = await listed();
    expect(shown).toMatchObject({ id: conflict.id, email: renamed });
    expect(new Date(shown!.createdAt).getTime()).toBeGreaterThan(
      conflict.createdAt.getTime(),
    );
    expect(
      await auditOf(holder.id, AUDIT_ACTIONS.USER_IDENTITY_CONFLICT),
    ).toHaveLength(2);
  });

  it("«dismissed» drops only the notice, and another attempt brings it back", async () => {
    const { cookie, holder, conflict } = await makeConflict();
    await resolve(conflict.id, "dismissed");
    expect(await conflictsOf(holder.id)).toEqual([]);
    expect(await statusWith(cookie)).toBe(200);
    expect(await userOf(sub)).toMatchObject({ id: holder.id, email });
    expect(
      await auditOf(holder.id, AUDIT_ACTIONS.USER_IDENTITY_DISMISSED),
    ).toMatchObject([{ source: "user" }]);
    expect((await signIn(otherSub)).error).toBe("identity_conflict");
    expect(await conflictsOf(holder.id)).toHaveLength(1);
  });

  it("«same_account» settles every notice of an account created twice", async () => {
    const { holder } = await makeConflict();
    data.userIds.push(holder.id);
    const thirdSub = `3${sub}`;
    expect((await signIn(thirdSub)).error).toBe("identity_conflict");
    const third = (await conflictsOf(holder.id)).find(
      (row) => row.googleSub === thirdSub,
    )!;
    await resolve(third.id, "same_account");
    expect(await conflictsOf(holder.id)).toEqual([]);
    expect((await signIn(thirdSub)).error).toBeNull();
    expect((await userOf(thirdSub))!.id).toBe(holder.id);
  });

  it("«release_address» settles a swap of addresses and nobody loses the role", async () => {
    const second = `second-${email}`;
    await signIn(sub, email);
    await signIn(otherSub, second);
    const one = (await userOf(sub))!;
    const two = (await userOf(otherSub))!;
    await giveRole(one.id, SYSTEM_ROLES.MODERADOR);
    await giveRole(two.id, SYSTEM_ROLES.MODERADOR);
    const roleId = (await userOf(sub))!.roleId;

    expect((await signIn(sub, second)).error).toBe("identity_conflict");
    expect((await signIn(otherSub, email)).error).toBe("identity_conflict");
    const [conflict] = await conflictsOf(two.id);
    await resolve(conflict!.id, "release_address");
    expect(await userOf(otherSub)).toMatchObject({
      email: `retirado+${two.id}@invalid`,
      roleId,
    });
    expect(
      await auditOf(two.id, AUDIT_ACTIONS.USER_IDENTITY_RELEASED),
    ).toMatchObject([{ after: { sessionsEnded: 1 } }]);

    expect((await signIn(sub, second)).error).toBeNull();
    expect((await signIn(otherSub, email)).error).toBeNull();
    expect(await userOf(sub)).toMatchObject({
      id: one.id,
      email: second,
      roleId,
    });
    expect(await userOf(otherSub)).toMatchObject({ id: two.id, email, roleId });
    expect(await conflictsOf(one.id)).toEqual([]);
    expect(await conflictsOf(two.id)).toEqual([]);
  });

  describe("INITIAL_ADMIN_EMAIL created again", () => {
    const signInAdmin = (googleSub: string, hd?: string) =>
      signInWithGoogle(auth, { sub: googleSub, email: INITIAL_ADMIN, hd });
    // One address for them all, so each test frees it at the end.
    afterEach(async () => {
      await db
        .delete(schema.users)
        .where(eq(schema.users.email, INITIAL_ADMIN));
    });

    it("is linked by itself while there is no other Admin, so nobody is locked out", async () => {
      const first = await signInAdmin(sub, "example.test");
      const admin = (await userOf(sub))!;
      const { error, cookie } = await signInAdmin(otherSub, "example.test");
      expect(error).toBeNull();
      expect(await statusWith(cookie)).toBe(200);
      expect(await statusWith(first.cookie)).toBe(401);
      expect(await userOf(otherSub)).toMatchObject({
        id: admin.id,
        roleId: admin.roleId,
      });
      expect(await userOf(sub)).toBeUndefined();
      expect(
        await auditOf(admin.id, AUDIT_ACTIONS.USER_IDENTITY_RELINKED),
      ).toMatchObject([{ source: "auth", actorUserId: null }]);
    });

    it("waits for another Admin when there is one", async () => {
      await signInAdmin(sub, "example.test");
      const admin = (await userOf(sub))!;
      const other = await data.user({ role: SYSTEM_ROLES.ADMIN });
      // An Admin who never signed in with Google cannot answer.
      expect((await signInAdmin(otherSub, "example.test")).error).toBeNull();
      await db.insert(schema.accounts).values({
        id: `link-${other.id}`,
        userId: other.id,
        providerId: "google",
        accountId: `4${sub}`,
      });
      expect((await signInAdmin(sub, "example.test")).error).toBe(
        "identity_conflict",
      );
      expect(await conflictsOf(admin.id)).toHaveLength(1);
      expect((await userOf(otherSub))!.id).toBe(admin.id);
      await db
        .update(schema.users)
        .set({ roleId: null })
        .where(eq(schema.users.id, other.id));
    });

    it("is never handed to a personal Google account", async () => {
      await signInAdmin(sub, "example.test");
      expect((await signInAdmin(otherSub)).error).toBe("identity_conflict");
      expect(await userOf(otherSub)).toBeUndefined();
    });
  });

  it("closes every session of a Google account for the Intranet", async () => {
    const one = await signIn(sub);
    const two = await signIn(sub);
    const user = (await userOf(sub))!;
    expect(await sessionsOf(user.id)).toHaveLength(2);

    const answer = await callRevoke(sub);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(await answer.json()).toEqual({ matched: true });
    expect(await sessionsOf(user.id)).toEqual([]);
    expect(await statusWith(one.cookie)).toBe(401);
    expect(await statusWith(two.cookie)).toBe(401);
    expect(
      await auditOf(user.id, AUDIT_ACTIONS.USER_SESSIONS_REVOKED),
    ).toMatchObject([{ source: "intranet", actorUserId: null }]);
    expect(
      await auditOf(user.id, AUDIT_ACTIONS.AUTH_SESSION_ENDED),
    ).toHaveLength(2);

    // It can sign in again, and an unknown account is no error.
    expect(await statusWith((await signIn(sub)).cookie)).toBe(200);
    expect(await (await callRevoke("999")).json()).toEqual({ matched: false });
    expect((await callRevoke("someone@example.test")).status).toBe(400);
  });
});
