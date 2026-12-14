import { resetDesk } from "@/lib/chain";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    return NextResponse.json(await resetDesk());
  } catch (error) {
    const message = error instanceof Error ? error.message : "The chain could not be reset.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
