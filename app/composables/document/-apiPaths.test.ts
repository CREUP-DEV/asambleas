import { describe, expect, it } from "vitest";
import { amendmentsApi, assemblyApi, documentApi } from "./-apiPaths";

describe("API paths of documents and amendments (ARQ-24)", () => {
  it("builds the same paths the readers wrote by hand", () => {
    const id = "6f1c-a b";
    const base = `/api/assemblies/${encodeURIComponent(id)}`;
    expect(assemblyApi(id)).toBe("/api/assemblies/6f1c-a%20b");
    expect(documentApi(base, "d/1")).toBe(
      `${base}/documents/${encodeURIComponent("d/1")}`,
    );
    expect(amendmentsApi(base, "d1")).toBe(`${base}/documents/d1/amendments`);
    expect(amendmentsApi(base, "d1", "e?1")).toBe(
      `${base}/documents/d1/amendments/e%3F1`,
    );
  });

  it("leaves a UUID as it is, as the unencoded readers sent it", () => {
    const uuid = "0f8fad5b-d9cb-469f-a165-70867728950e";
    expect(documentApi("/api/assemblies/a", uuid)).toBe(
      `/api/assemblies/a/documents/${uuid}`,
    );
  });
});
