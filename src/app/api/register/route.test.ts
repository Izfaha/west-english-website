import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST, PRICE_MAP, VALID_LEVELS, sanitize } from "./route";

const { getPoolMock, rateLimitMock } = vi.hoisted(() => ({
  getPoolMock: vi.fn(),
  rateLimitMock: vi.fn(() => true),
}));

vi.mock("@/lib/db", () => ({ getPool: getPoolMock }));
vi.mock("@/lib/rate-limit", () => ({
  rateLimit: rateLimitMock,
  getClientIp: () => "127.0.0.1",
}));

const validRegistration = {
  nama: "Budi",
  jenis_kelamin: "Laki-laki",
  umur: 20,
  ttl: "Bandung",
  alamat: "Jl. Merdeka",
  email: "budi@example.com",
  whatsapp: "6281234567890",
  program: "Kids / Month",
  level: "Basic",
  voucher_code: "WEST-ABCD2345",
};

function requestWithVoucher() {
  return new NextRequest("http://localhost/api/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(validRegistration),
  });
}

describe("sanitize", () => {
  it("membuang tanda kurung siku", () => {
    expect(sanitize("<b>Budi</b>")).toBe("bBudi/b");
    expect(sanitize("<script>alert(1)</script>")).toBe("scriptalert(1)/script");
    expect(sanitize("tanpa tag")).toBe("tanpa tag");
  });

  it("mentrims whitespace di awal dan akhir", () => {
    expect(sanitize("  Budi  ")).toBe("Budi");
    expect(sanitize("\n\tBudi\t\n")).toBe("Budi");
  });

  it("membatasi maksimal 500 karakter", () => {
    expect(sanitize("x".repeat(600))).toHaveLength(500);
    expect(sanitize("x".repeat(500))).toHaveLength(500);
    expect(sanitize("x".repeat(499))).toHaveLength(499);
  });

  it("memotong SETELAH strip dan trim", () => {
    const padded = " ".repeat(10) + "x".repeat(600);
    expect(sanitize(padded)).toHaveLength(500);
  });

  it("mengembalikan string kosong untuk input kosong", () => {
    expect(sanitize("")).toBe("");
  });
});

describe("PRICE_MAP", () => {
  it("memuat enam kombinasi program dengan dua titik harga", () => {
    expect(Object.keys(PRICE_MAP)).toHaveLength(6);
    expect(PRICE_MAP["Kids / Month"]).toBe(250000);
    expect(PRICE_MAP["Teenager / Month"]).toBe(250000);
    expect(PRICE_MAP["Adult / Month"]).toBe(250000);
    expect(PRICE_MAP["Kids / 2 Weeks"]).toBe(165000);
    expect(PRICE_MAP["Teenager / 2 Weeks"]).toBe(165000);
    expect(PRICE_MAP["Adult / 2 Weeks"]).toBe(165000);
  });

  it("tidak memuat program di luar daftar", () => {
    expect(PRICE_MAP["Corporate / Month"]).toBeUndefined();
    expect(PRICE_MAP["Kids / Year"]).toBeUndefined();
  });
});

describe("VALID_LEVELS", () => {
  it("memuat tepat empat level yang dikenali", () => {
    expect(VALID_LEVELS).toEqual(["Pre basic", "Basic", "Intermediate", "Advance"]);
  });
});

describe("POST /api/register voucher claims", () => {
  let connection: {
    beginTransaction: ReturnType<typeof vi.fn>;
    query: ReturnType<typeof vi.fn>;
    commit: ReturnType<typeof vi.fn>;
    rollback: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    connection = {
      beginTransaction: vi.fn().mockResolvedValue(undefined),
      query: vi.fn(),
      commit: vi.fn().mockResolvedValue(undefined),
      rollback: vi.fn().mockResolvedValue(undefined),
      release: vi.fn(),
    };
    getPoolMock.mockReturnValue({
      getConnection: vi.fn().mockResolvedValue(connection),
    });
    rateLimitMock.mockReturnValue(true);
  });

  it("uses the discount only after an atomic voucher claim succeeds", async () => {
    connection.query
      .mockResolvedValueOnce([[
        {
          id: 8,
          expires_at: null,
          is_used: 0,
          discount_1bulan: 51000,
          discount_2minggu: 65000,
        },
      ], []])
      .mockResolvedValueOnce([{ affectedRows: 1 }, []])
      .mockResolvedValueOnce([{ insertId: 42 }, []])
      .mockResolvedValueOnce([{ affectedRows: 1 }, []]);

    const response = await POST(requestWithVoucher());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true, total_bayar: 199000 });
    expect(connection.query.mock.calls[0][0]).toContain("FOR UPDATE");
    expect(connection.query.mock.calls[1][0]).toContain("WHERE id = ? AND is_used = 0");
    expect(connection.query.mock.calls[3][0]).toContain("used_by_lead_id");
    expect(connection.commit).toHaveBeenCalledOnce();
    expect(connection.rollback).not.toHaveBeenCalled();
  });

  it("does not apply the discount when the conditional voucher claim fails", async () => {
    connection.query
      .mockResolvedValueOnce([[
        {
          id: 8,
          expires_at: null,
          is_used: 0,
          discount_1bulan: 51000,
          discount_2minggu: 65000,
        },
      ], []])
      .mockResolvedValueOnce([{ affectedRows: 0 }, []])
      .mockResolvedValueOnce([{ insertId: 42 }, []]);

    const response = await POST(requestWithVoucher());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true, total_bayar: 250000 });
    expect(connection.query.mock.calls.some(([sql]) => String(sql).includes("used_by_lead_id"))).toBe(false);
    expect(connection.commit).toHaveBeenCalledOnce();
  });
});
