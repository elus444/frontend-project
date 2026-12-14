import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import {
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  encodePacked,
  formatUnits,
  http,
  keccak256,
  parseUnits,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { erc20Abi, liquidityRouterAbi, poolManagerAbi, swapRouterAbi } from "./abi";
import {
  mockErc20Bytecode,
  poolManagerBytecode,
  poolModifyLiquidityTestBytecode,
  poolSwapTestBytecode,
} from "./bytecode";

const execFileAsync = promisify(execFile);

const PORT = 18545;
const CHAIN_ID = 31337;
const STATE_PATH = "/tmp/v4-desk-state.json";
const KEY_PATH = "/tmp/v4-desk-key";
const ANVIL_DIR = "/tmp/v4-desk-anvil";
const SQRT_PRICE_1_1 = 79228162514264337593543950336n;
const MIN_SQRT_PRICE = 4295128739n;
const MAX_SQRT_PRICE = 1461446703485210103287273052203988822378723970342n;
const FEE = 3000;
const TICK_SPACING = 60;
const TICK_LOWER = -600;
const TICK_UPPER = 600;
const SEED_LIQUIDITY = 1_000_000n * 10n ** 18n;
const MINT = 1_000_000_000n * 10n ** 18n;
const MAX_SWAP = 10_000;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const SALT = `0x${"0".repeat(64)}` as Hex;

const chain = {
  id: CHAIN_ID,
  name: "Desk",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [`http://127.0.0.1:${PORT}`] } },
} as const;

type PoolKey = {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
};

type DeskState = {
  pid: number;
  trader: Address;
  manager: Address;
  swapRouter: Address;
  liquidityRouter: Address;
  token0: Address;
  token1: Address;
  symbol0: string;
  symbol1: string;
  key: PoolKey;
};

type Desk = ReturnType<typeof attach>;

type GlobalDesk = {
  booting?: Promise<Desk>;
  desk?: Desk;
};

const holder = globalThis as typeof globalThis & { __v4Desk?: GlobalDesk };

function bag(): GlobalDesk {
  if (!holder.__v4Desk) holder.__v4Desk = {};
  return holder.__v4Desk;
}

function readState(): DeskState | null {
  if (!existsSync(STATE_PATH)) return null;
  try {
    return JSON.parse(readFileSync(STATE_PATH, "utf8")) as DeskState;
  } catch {
    return null;
  }
}

async function rpcReady(): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
    });
    const body = (await response.json()) as { result?: string };
    return body.result === "0x7a69";
  } catch {
    return false;
  }
}

async function findAnvil(): Promise<string> {
  const candidates = [
    process.env.ANVIL_PATH,
    join(homedir(), ".foundry", "bin", "anvil"),
    "/usr/local/bin/anvil",
    join(ANVIL_DIR, "anvil"),
  ].filter((value): value is string => Boolean(value));
  for (const path of candidates) {
    if (existsSync(path)) return path;
  }
  mkdirSync(ANVIL_DIR, { recursive: true });
  const archive = join(ANVIL_DIR, "foundry.tar.gz");
  const response = await fetch(
    "https://github.com/foundry-rs/foundry/releases/download/v1.10.1/foundry_v1.10.1_linux_amd64.tar.gz",
  );
  if (!response.ok || !response.body) {
    throw new Error("Could not download the chain client used to run the pool.");
  }
  await pipeline(Readable.fromWeb(response.body as never), createWriteStream(archive));
  await execFileAsync("tar", ["-xzf", archive, "-C", ANVIL_DIR]);
  const bin = join(ANVIL_DIR, "anvil");
  if (!existsSync(bin)) throw new Error("The chain client archive did not contain anvil.");
  return bin;
}

function stopRecordedProcess() {
  const state = readState();
  if (state?.pid) {
    try {
      process.kill(state.pid);
    } catch {
      // already gone
    }
  }
  bag().desk = undefined;
}

async function startAnvil(bin: string): Promise<{ child: ChildProcess; privateKey: Hex }> {
  stopRecordedProcess();
  const child = spawn(
    bin,
    [
      "--host",
      "127.0.0.1",
      "--port",
      String(PORT),
      "--chain-id",
      String(CHAIN_ID),
      "--accounts",
      "1",
      "--balance",
      "10000",
      "--gas-limit",
      "30000000",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  child.unref();
  let log = "";
  const collect = (chunk: Buffer) => {
    log += chunk.toString();
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  const started = Date.now();
  while (Date.now() - started < 20000) {
    const match = log.match(/Private Keys[\s\S]*?\(0\)\s+(0x[0-9a-fA-F]{64})/);
    if (match && (await rpcReady())) {
      return { child, privateKey: match[1] as Hex };
    }
    if (child.exitCode != null) throw new Error("The local chain stopped before it was ready.");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  child.kill();
  throw new Error("The local chain did not start.");
}

function attach(state: DeskState, privateKey: Hex) {
  const account = privateKeyToAccount(privateKey);
  const transport = http(`http://127.0.0.1:${PORT}`);
  return {
    ...state,
    account,
    publicClient: createPublicClient({ chain, transport }),
    wallet: createWalletClient({ account, chain, transport }),
  };
}

async function deploy(): Promise<Desk> {
  const { child, privateKey } = await startAnvil(await findAnvil());
  writeFileSync(KEY_PATH, privateKey, { mode: 0o600 });
  const draft = attach(
    {
      pid: child.pid ?? 0,
      trader: privateKeyToAccount(privateKey).address,
      manager: ZERO,
      swapRouter: ZERO,
      liquidityRouter: ZERO,
      token0: ZERO,
      token1: ZERO,
      symbol0: "",
      symbol1: "",
      key: { currency0: ZERO, currency1: ZERO, fee: FEE, tickSpacing: TICK_SPACING, hooks: ZERO },
    },
    privateKey,
  );
  const { publicClient, wallet, account } = draft;
  const trader = draft.trader;

  const send = async (hash: Hex) => {
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error("A deployment transaction reverted.");
    return receipt;
  };

  const managerReceipt = await send(
    await wallet.deployContract({
      account,
      abi: poolManagerAbi,
      bytecode: poolManagerBytecode,
      args: [trader],
      gas: 30_000_000n,
    }),
  );
  const manager = managerReceipt.contractAddress;
  if (!manager) throw new Error("PoolManager did not return an address.");

  const deployToken = async (name: string, symbol: string) => {
    const receipt = await send(
      await wallet.deployContract({
      account,
        abi: erc20Abi,
        bytecode: mockErc20Bytecode,
        args: [name, symbol, 18],
        gas: 5_000_000n,
      }),
    );
    if (!receipt.contractAddress) throw new Error(`${symbol} did not return an address.`);
    return receipt.contractAddress;
  };

  const cedar = await deployToken("Cedar", "CDR");
  const harbor = await deployToken("Harbor", "HBR");
  const [token0, token1, symbol0, symbol1] =
    cedar.toLowerCase() < harbor.toLowerCase()
      ? [cedar, harbor, "CDR", "HBR"]
      : [harbor, cedar, "HBR", "CDR"];

  const swapReceipt = await send(
    await wallet.deployContract({
      account,
      abi: swapRouterAbi,
      bytecode: poolSwapTestBytecode,
      args: [manager],
      gas: 8_000_000n,
    }),
  );
  const liquidityReceipt = await send(
    await wallet.deployContract({
      account,
      abi: liquidityRouterAbi,
      bytecode: poolModifyLiquidityTestBytecode,
      args: [manager],
      gas: 8_000_000n,
    }),
  );
  const swapRouter = swapReceipt.contractAddress;
  const liquidityRouter = liquidityReceipt.contractAddress;
  if (!swapRouter || !liquidityRouter) throw new Error("A router did not return an address.");

  const key: PoolKey = {
    currency0: token0,
    currency1: token1,
    fee: FEE,
    tickSpacing: TICK_SPACING,
    hooks: ZERO,
  };

  for (const token of [token0, token1]) {
    await send(await wallet.writeContract({
      account, address: token, abi: erc20Abi, functionName: "mint", args: [trader, MINT] }));
    await send(await wallet.writeContract({
      account, address: token, abi: erc20Abi, functionName: "approve", args: [swapRouter, MINT] }));
    await send(
      await wallet.writeContract({
      account, address: token, abi: erc20Abi, functionName: "approve", args: [liquidityRouter, MINT] }),
    );
  }

  await send(
    await wallet.writeContract({
      account,
      address: manager,
      abi: poolManagerAbi,
      functionName: "initialize",
      args: [key, SQRT_PRICE_1_1],
    }),
  );
  await send(
    await wallet.writeContract({
      account,
      address: liquidityRouter,
      abi: liquidityRouterAbi,
      functionName: "modifyLiquidity",
      args: [key, { tickLower: TICK_LOWER, tickUpper: TICK_UPPER, liquidityDelta: SEED_LIQUIDITY, salt: SALT }, "0x"],
      gas: 5_000_000n,
    }),
  );

  const state: DeskState = {
    pid: child.pid ?? 0,
    trader,
    manager,
    swapRouter,
    liquidityRouter,
    token0,
    token1,
    symbol0,
    symbol1,
    key,
  };
  writeFileSync(STATE_PATH, JSON.stringify(state));
  const desk = attach(state, privateKey);
  bag().desk = desk;
  return desk;
}

function savedKey(saved: DeskState): Hex | null {
  if (!existsSync(KEY_PATH)) return null;
  const key = readFileSync(KEY_PATH, "utf8").trim() as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) return null;
  if (privateKeyToAccount(key).address.toLowerCase() !== saved.trader.toLowerCase()) return null;
  return key;
}

export async function ensureDesk(): Promise<Desk> {
  const current = bag();
  if (current.desk && (await rpcReady())) return current.desk;
  if (!current.booting) {
    current.booting = (async () => {
      const saved = readState();
      const key = saved ? savedKey(saved) : null;
      if (saved && key && (await rpcReady())) {
        const desk = attach(saved, key);
        current.desk = desk;
        return desk;
      }
      return deploy();
    })().finally(() => {
      current.booting = undefined;
    });
  }
  return current.booting;
}

export async function resetDesk(): Promise<DeskView> {
  stopRecordedProcess();
  rmSync(STATE_PATH, { force: true });
  rmSync(KEY_PATH, { force: true });
  bag().desk = undefined;
  await deploy();
  return readDesk();
}

export type DeskView = {
  chainId: number;
  trader: Address;
  manager: Address;
  swapRouter: Address;
  liquidityRouter: Address;
  token0: Address;
  token1: Address;
  symbol0: string;
  symbol1: string;
  fee: number;
  tickSpacing: number;
  tickLower: number;
  tickUpper: number;
  sqrtPriceX96: string;
  tick: number;
  liquidity: string;
  price: string;
  balance0: string;
  balance1: string;
};

function priceFromSqrt(sqrtPriceX96: bigint): string {
  const q96 = 2n ** 96n;
  const scale = 10n ** 12n;
  const scaled = (sqrtPriceX96 * sqrtPriceX96 * scale) / (q96 * q96);
  const whole = scaled / scale;
  const fraction = (scaled % scale).toString().padStart(12, "0").slice(0, 6);
  return `${whole}.${fraction}`;
}

export async function readDesk(): Promise<DeskView> {
  const desk = await ensureDesk();
  const poolId = keccak256(
    encodeAbiParameters(
      [
        { type: "address" },
        { type: "address" },
        { type: "uint24" },
        { type: "int24" },
        { type: "address" },
      ],
      [desk.key.currency0, desk.key.currency1, desk.key.fee, desk.key.tickSpacing, desk.key.hooks],
    ),
  );
  const stateSlot = keccak256(
    encodePacked(["bytes32", "bytes32"], [poolId, `0x${(6).toString(16).padStart(64, "0")}`]),
  );
  const liquiditySlot = `0x${(BigInt(stateSlot) + 3n).toString(16).padStart(64, "0")}` as Hex;
  const [slot0, liquidityWord, balance0, balance1] = await Promise.all([
    desk.publicClient.readContract({
      address: desk.manager,
      abi: poolManagerAbi,
      functionName: "extsload",
      args: [stateSlot],
    }),
    desk.publicClient.readContract({
      address: desk.manager,
      abi: poolManagerAbi,
      functionName: "extsload",
      args: [liquiditySlot],
    }),
    desk.publicClient.readContract({
      address: desk.token0,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [desk.trader],
    }),
    desk.publicClient.readContract({
      address: desk.token1,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [desk.trader],
    }),
  ]);
  const word = BigInt(slot0);
  const sqrtPriceX96 = word & ((1n << 160n) - 1n);
  let tick = Number((word >> 160n) & 0xffffffn);
  if (tick >= 0x800000) tick -= 0x1000000;
  const liquidity = BigInt(liquidityWord) & ((1n << 128n) - 1n);
  return {
    chainId: CHAIN_ID,
    trader: desk.trader,
    manager: desk.manager,
    swapRouter: desk.swapRouter,
    liquidityRouter: desk.liquidityRouter,
    token0: desk.token0,
    token1: desk.token1,
    symbol0: desk.symbol0,
    symbol1: desk.symbol1,
    fee: FEE,
    tickSpacing: TICK_SPACING,
    tickLower: TICK_LOWER,
    tickUpper: TICK_UPPER,
    sqrtPriceX96: sqrtPriceX96.toString(),
    tick,
    liquidity: liquidity.toString(),
    price: priceFromSqrt(sqrtPriceX96),
    balance0: formatUnits(balance0, 18),
    balance1: formatUnits(balance1, 18),
  };
}

export async function swap(input: { zeroForOne: boolean; amount: string }) {
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_SWAP) {
    throw new Error(`Enter an amount between 0 and ${MAX_SWAP}.`);
  }
  const desk = await ensureDesk();
  const hash = await desk.wallet.writeContract({
    account: desk.account,
    address: desk.swapRouter,
    abi: swapRouterAbi,
    functionName: "swap",
    args: [
      desk.key,
      {
        zeroForOne: input.zeroForOne,
        amountSpecified: -parseUnits(input.amount, 18),
        sqrtPriceLimitX96: input.zeroForOne ? MIN_SQRT_PRICE + 1n : MAX_SQRT_PRICE - 1n,
      },
      { takeClaims: false, settleUsingBurn: false },
      "0x",
    ],
    gas: 2_000_000n,
  });
  const receipt = await desk.publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("The swap reverted.");
  return readDesk();
}

export async function changeLiquidity(input: { add: boolean }) {
  const desk = await ensureDesk();
  const hash = await desk.wallet.writeContract({
    account: desk.account,
    address: desk.liquidityRouter,
    abi: liquidityRouterAbi,
    functionName: "modifyLiquidity",
    args: [
      desk.key,
      {
        tickLower: TICK_LOWER,
        tickUpper: TICK_UPPER,
        liquidityDelta: input.add ? SEED_LIQUIDITY / 10n : -(SEED_LIQUIDITY / 10n),
        salt: SALT,
      },
      "0x",
    ],
    gas: 3_000_000n,
  });
  const receipt = await desk.publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("The liquidity change reverted.");
  return readDesk();
}
