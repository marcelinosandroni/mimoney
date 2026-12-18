import { describe, expect, it } from "vitest";
import { checkDatabase, healthResponse } from "@/lib/server/health";

type RpcClient = Parameters<typeof checkDatabase>[0];

function fakeClient(impl: () => Promise<unknown>): RpcClient {
  return { rpc: impl } as unknown as RpcClient;
}

describe("checkDatabase", () => {
  it("returns ok when the health_check RPC answers 'ok'", async () => {
    const db = await checkDatabase(fakeClient(async () => ({ data: "ok", error: null })));
    expect(db).toBe("ok");
  });

  it("returns error when the RPC resolves with an error", async () => {
    const db = await checkDatabase(
      fakeClient(async () => ({ data: null, error: { message: "boom" } })),
    );
    expect(db).toBe("error");
  });

  it("returns error when the RPC resolves with unexpected data", async () => {
    const db = await checkDatabase(
      fakeClient(async () => ({ data: "nope", error: null })),
    );
    expect(db).toBe("error");
  });

  it("returns error instead of throwing when the network is down", async () => {
    const db = await checkDatabase(
      fakeClient(async () => {
        throw new Error("ECONNREFUSED");
      }),
    );
    expect(db).toBe("error");
  });
});

describe("healthResponse", () => {
  it("answers 200 {db:'ok'} when the database is ok", () => {
    expect(healthResponse("ok")).toEqual({ status: 200, body: { db: "ok" } });
  });

  it("answers 503 {db:'error'} when the database is down", () => {
    expect(healthResponse("error")).toEqual({ status: 503, body: { db: "error" } });
  });
});
