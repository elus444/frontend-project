import { changeLiquidity } from "@/lib/chain";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { add?: boolean };
    if (typeof body.add !== "boolean") {
      return NextResponse.json({ error: "Send whether to add or remove liquidity." }, { status: 400 });
    }
    return NextResponse.json(await changeLiquidity({ add: body.add }));
  } catch (error) {
    const message = error instanceof Error ? error.message : "The liquidity change failed.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
