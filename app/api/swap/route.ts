import { swap } from "@/lib/chain";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { zeroForOne?: boolean; amount?: string };
    if (typeof body.zeroForOne !== "boolean" || typeof body.amount !== "string") {
      return NextResponse.json({ error: "Send a direction and an amount." }, { status: 400 });
    }
    return NextResponse.json(await swap({ zeroForOne: body.zeroForOne, amount: body.amount }));
  } catch (error) {
    const message = error instanceof Error ? error.message : "The swap failed.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
