import { NextRequest, NextResponse } from "next/server";
import { rateLimit, getClientIp } from "@/lib/rate-limit";
import { getPool } from "@/lib/db";
import { RowDataPacket, ResultSetHeader } from "mysql2";

interface VoucherRow extends RowDataPacket {
  id: number;
  expires_at: Date | string | null;
  is_used: number;
  discount_1bulan: number;
  discount_2minggu: number;
}

export const PRICE_MAP: Record<string, number> = {
  "Kids / Month": 250000,
  "Teenager / Month": 250000,
  "Adult / Month": 250000,
  "Kids / 2 Weeks": 165000,
  "Teenager / 2 Weeks": 165000,
  "Adult / 2 Weeks": 165000,
};

export const VALID_LEVELS = ["Pre basic", "Basic", "Intermediate", "Advance"];

export function sanitize(str: string): string {
  return str.replace(/[<>]/g, "").trim().slice(0, 500);
}

export async function POST(req: NextRequest) {
  if (!rateLimit(getClientIp(req.headers))) {
    return NextResponse.json({ success: false, error: "Terlalu banyak permintaan, coba lagi nanti" }, { status: 429 });
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: "Invalid JSON" }, { status: 400 });
  }

  const { nama, jenis_kelamin, umur, ttl, alamat, email, whatsapp, program, level, voucher_code } = body;

  if (
    !nama || typeof nama !== "string" ||
    !jenis_kelamin || typeof jenis_kelamin !== "string" ||
    !umur || typeof umur !== "number" ||
    !ttl || typeof ttl !== "string" ||
    !alamat || typeof alamat !== "string" ||
    !email || typeof email !== "string" ||
    !whatsapp || typeof whatsapp !== "string" ||
    !program || typeof program !== "string"
  ) {
    return NextResponse.json({ success: false, error: "Data tidak lengkap" }, { status: 400 });
  }

  if (!level || !VALID_LEVELS.includes(level)) {
    return NextResponse.json({ success: false, error: "Level tidak valid" }, { status: 400 });
  }

  if (email && typeof email === "string" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ success: false, error: "Format email tidak valid" }, { status: 400 });
  }

  if (!/^[0-9+\-\s()]{7,20}$/.test(whatsapp)) {
    return NextResponse.json({ success: false, error: "Format nomor WhatsApp tidak valid" }, { status: 400 });
  }

  const basePrice = PRICE_MAP[program];
  if (basePrice === undefined) {
    return NextResponse.json({ success: false, error: "Program tidak valid" }, { status: 400 });
  }

  const pool = getPool();
  let discountAmount = 0;
  let voucherId: number | null = null;

  const safeName = sanitize(nama);
  const safeJK = sanitize(jenis_kelamin);
  const safeUmur = Math.min(Math.max(Math.floor(umur), 1), 100);
  const safeTtl = sanitize(ttl);
  const safeAlamat = sanitize(alamat);
  const safeEmail = sanitize(email);
  const safeWa = sanitize(whatsapp);
  const safeVoucher = typeof voucher_code === "string" && voucher_code ? sanitize(voucher_code).toUpperCase() : null;

  let connection: Awaited<ReturnType<typeof pool.getConnection>>;
  try {
    connection = await pool.getConnection();
  } catch (error) {
    console.error("Gagal terhubung ke database pendaftaran", error);
    return NextResponse.json({ success: false, error: "Gagal menyimpan data pendaftaran" }, { status: 500 });
  }

  try {
    await connection.beginTransaction();

    if (typeof voucher_code === "string" && voucher_code) {
      const [rows] = await connection.query<VoucherRow[]>(
        "SELECT id, expires_at, is_used, discount_1bulan, discount_2minggu FROM west_vouchers WHERE code = ? FOR UPDATE",
        [voucher_code.trim().toUpperCase()]
      );
      const voucher = rows[0];
      const notExpired = voucher && (!voucher.expires_at || new Date() <= new Date(voucher.expires_at));

      if (voucher && notExpired && !voucher.is_used) {
        const [claim] = await connection.query<ResultSetHeader>(
          "UPDATE west_vouchers SET is_used = 1, used_at = NOW() WHERE id = ? AND is_used = 0",
          [voucher.id]
        );

        if (claim.affectedRows === 1) {
          voucherId = voucher.id;
          const isMonth = program.includes("Month");
          discountAmount = isMonth ? voucher.discount_1bulan : voucher.discount_2minggu;
        }
      }
    }

    const totalBayar = Math.max(0, basePrice - discountAmount);
    const [result] = await connection.query<ResultSetHeader>(
      `INSERT INTO west_leads (nama, jenis_kelamin, umur, ttl, alamat, whatsapp, email, program, level, voucher_code, discount_amount, total_bayar, status_bayar)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending')`,
      [safeName, safeJK, safeUmur, safeTtl, safeAlamat, safeWa, safeEmail, program, level, safeVoucher, discountAmount, totalBayar]
    );

    if (voucherId) {
      const [linkedVoucher] = await connection.query<ResultSetHeader>(
        "UPDATE west_vouchers SET used_by_lead_id = ? WHERE id = ? AND is_used = 1",
        [result.insertId, voucherId]
      );
      if (linkedVoucher.affectedRows !== 1) {
        throw new Error("Voucher claim could not be linked to the registration.");
      }
    }

    await connection.commit();
    return NextResponse.json({ success: true, total_bayar: totalBayar });
  } catch (error) {
    await connection.rollback();
    console.error("Gagal menyimpan data pendaftaran", error);
    return NextResponse.json({ success: false, error: "Gagal menyimpan data pendaftaran" }, { status: 500 });
  } finally {
    connection.release();
  }
}
