import { describe, expect, it } from "vitest";
import { databaseName, isScratchDatabase } from "./db";

describe("the database a *.db.test.ts suite may write to", () => {
  it("reads the name from the URL", () => {
    expect(databaseName("postgres://u:p@localhost:5433/drive_scratch")).toBe(
      "drive_scratch",
    );
    expect(databaseName("postgres://u:p@localhost:5433/")).toBeNull();
    expect(databaseName("not a url")).toBeNull();
    expect(databaseName("")).toBeNull();
  });

  it("accepts only a name with a whole scratch or test segment", () => {
    expect(isScratchDatabase("drive_scratch")).toBe(true);
    expect(isScratchDatabase("creup_test")).toBe(true);
    expect(isScratchDatabase("test-db")).toBe(true);
    expect(isScratchDatabase("creup_latest")).toBe(false);
    expect(isScratchDatabase("creup_asambleas")).toBe(false);
    expect(isScratchDatabase(null)).toBe(false);
  });
});
