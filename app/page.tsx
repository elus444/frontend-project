"use client";

import { useCallback, useEffect, useState } from "react";

type DeskView = {
  chainId: number;
  trader: string;
  manager: string;
  swapRouter: string;
  liquidityRouter: string;
  token0: string;
  token1: string;
  symbol0: string;
  symbol1: string;
  fee: number;
  tickSpacing: number;
  tickLower: number;
  tickUpper: number;
  tick: number;
  liquidity: string;
  price: string;
  balance0: string;
  balance1: string;
};

function trimAmount(value: string) {
  const [whole, fraction = ""] = value.split(".");
  const trimmed = fraction.slice(0, 4).replace(/0+$/, "");
  return trimmed ? `${whole}.${trimmed}` : whole;
}

export default function Page() {
  const [desk, setDesk] = useState<DeskView | null>(null);
  const [amount, setAmount] = useState("1");
  const [zeroForOne, setZeroForOne] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("Starting the chain and deploying PoolManager.");

  const load = useCallback(async () => {
    const response = await fetch("/api/state");
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "The pool could not be loaded.");
    setDesk(body);
    setNote("Pool is live. Swaps settle on this chain.");
  }, []);

  useEffect(() => {
    load().catch((reason: Error) => setError(reason.message));
  }, [load]);

  async function post(url: string, payload?: unknown) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload === undefined ? undefined : JSON.stringify(payload),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "The transaction failed.");
      setDesk(body);
      setNote("Transaction confirmed.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The transaction failed.");
    } finally {
      setBusy(false);
    }
  }

  const pay = desk ? (zeroForOne ? desk.symbol0 : desk.symbol1) : "token";
  const receive = desk ? (zeroForOne ? desk.symbol1 : desk.symbol0) : "token";

  return (
    <main className="page">
      <header>
        <div>
          <p className="mark">Uniswap v4 core</p>
          <h1>Pool Desk</h1>
        </div>
        <p className="lede">
          This site deploys PoolManager, two test tokens, and a pool, then sends real swap and
          liquidity transactions. The chain runs with the site. It is not Ethereum mainnet, and the
          tokens have no money value. A restart of the server resets the pool.
        </p>
      </header>

      <section className="grid">
        <article className="card">
          <div className="price-label">
            {desk ? `${desk.symbol1} per ${desk.symbol0}` : "Price"}
          </div>
          <div className="price">{desk ? desk.price : "…"}</div>
          <div className="meta">
            <span>Fee {desk ? (desk.fee / 10000).toFixed(2) : "0.30"}%</span>
            <span>Tick {desk ? desk.tick : "—"}</span>
            <span>Range {desk ? `${desk.tickLower} to ${desk.tickUpper}` : "—"}</span>
            <span>Chain {desk ? desk.chainId : "—"}</span>
          </div>
          <div className="balances">
            <div className="balance">
              <span>{desk?.symbol0 ?? "Token 0"} in the desk wallet</span>
              <strong>{desk ? trimAmount(desk.balance0) : "…"}</strong>
            </div>
            <div className="balance">
              <span>{desk?.symbol1 ?? "Token 1"} in the desk wallet</span>
              <strong>{desk ? trimAmount(desk.balance1) : "…"}</strong>
            </div>
          </div>
          <p className="status">{note}</p>
          {desk && (
            <div className="addresses">
              <div>PoolManager {desk.manager}</div>
              <div>Swap router {desk.swapRouter}</div>
              <div>
                {desk.symbol0} {desk.token0}
              </div>
              <div>
                {desk.symbol1} {desk.token1}
              </div>
            </div>
          )}
        </article>

        <article className="card">
          <label htmlFor="amount">Pay {pay}</label>
          <input
            id="amount"
            type="number"
            min="0"
            max="10000"
            step="0.01"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
          />
          <div className="row">
            <button type="button" className="secondary" disabled={busy || !desk} onClick={() => setZeroForOne((value) => !value)}>
              Receive {receive}
            </button>
            <button type="button" disabled={busy || !desk} onClick={() => post("/api/swap", { zeroForOne, amount })}>
              {busy ? "Sending…" : "Swap"}
            </button>
          </div>
          <p className="price-label">The amount is for the swap. Liquidity buttons move a fixed slice of the pool, about 2,955 of each token.</p>
          <div className="actions">
            <button type="button" className="secondary" disabled={busy || !desk} onClick={() => post("/api/liquidity", { add: true })}>
              Add liquidity slice
            </button>
            <button type="button" className="secondary" disabled={busy || !desk} onClick={() => post("/api/liquidity", { add: false })}>
              Remove liquidity slice
            </button>
            <button type="button" className="secondary" disabled={busy} onClick={() => post("/api/reset")}>
              Reset chain
            </button>
          </div>
          {error && <p className="error">{error}</p>}
        </article>
      </section>
    </main>
  );
}
