import { readDesk } from "@/lib/chain";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json(await readDesk());
  } catch (error) {
    const message = error instanceof Error ? error.message : "The pool could not be read.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
