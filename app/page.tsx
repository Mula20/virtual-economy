"use client";

import { useState, useEffect, useRef } from "react";
import { auth, db } from "@/lib/firebase";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  User,
} from "firebase/auth";
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  onSnapshot,
  increment,
  runTransaction,
  addDoc,
  query,
  orderBy,
  limit,
  serverTimestamp,
  writeBatch,
} from "firebase/firestore";

interface InventoryEntry {
  name: string;
  description?: string;
  count: number;
  perkType?: "none" | "debt_relief" | "cash_bonus";
  perkValue?: number;
}

interface PortfolioMetaEntry {
  avgPrice: number;
}

interface UserProfile {
  uid: string;
  email: string;
  balance: number;
  savingsBalance: number;
  loanDebt: number;
  isAdmin: boolean;
  frozen?: boolean;
  portfolio?: Record<string, number>;
  portfolioMeta?: Record<string, PortfolioMetaEntry>;
  inventory?: Record<string, InventoryEntry>;
}

interface ShopItem {
  id: string;
  name: string;
  description?: string;
  price: number;
  stock: number; // -1 means unlimited
  perkType?: "none" | "debt_relief" | "cash_bonus";
  perkValue?: number;
}

interface CandlePoint {
  o: number;
  h: number;
  l: number;
  c: number;
}

interface MarketAsset {
  id: string;
  symbol: string;
  name: string;
  price: number;
  history?: CandlePoint[];
}

interface ChoreItem {
  id: string;
  title: string;
  reward: number;
  status: "open" | "pending";
  claimedByUid?: string;
  claimedByEmail?: string;
}

interface TxLog {
  id: string;
  text: string;
  createdAt?: { seconds: number };
}

type TabKey = "dashboard" | "crypto" | "shop" | "leaderboard" | "activity";
type FeedFilter = "all" | "bank" | "crypto" | "shop" | "chores";

function fmtMoney(val: number): string {
  const safe = Number.isFinite(val) ? val : 0;
  const rounded = Math.round(safe * 100) / 100;
  const hasCents = Math.abs(rounded % 1) > 0.001;
  return `$${rounded.toLocaleString(undefined, {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

function classifyTx(text: string): Exclude<FeedFilter, "all"> {
  const upper = text.toUpperCase();
  if (upper.includes("[CHORE")) return "chores";
  if (upper.includes("[SHOP]") || upper.includes("[REDEEMED]") || upper.includes('BOUGHT "')) {
    return "shop";
  }
  if (
    upper.includes("[CEO CRYPTO]") ||
    upper.includes("[CEO RIG]") ||
    upper.includes(" BOUGHT ") ||
    upper.includes(" SOLD ")
  ) {
    return "crypto";
  }
  return "bank";
}

function makeSeedHistory(startPrice: number): CandlePoint[] {
  const pts: CandlePoint[] = [];
  let cur = Math.max(0.01, startPrice);
  for (let i = 0; i < 24; i++) {
    const pct = (Math.random() - 0.48) * 0.04;
    const next = Math.max(0.01, Number((cur * (1 + pct)).toFixed(2)));
    const high = Math.max(cur, next) * (1 + Math.random() * 0.015);
    const low = Math.max(0.01, Math.min(cur, next) * (1 - Math.random() * 0.015));
    pts.push({
      o: cur,
      h: Number(high.toFixed(2)),
      l: Number(low.toFixed(2)),
      c: next,
    });
    cur = next;
  }
  if (pts.length > 0) {
    pts[pts.length - 1].c = startPrice;
    pts[pts.length - 1].h = Math.max(pts[pts.length - 1].h, startPrice);
    pts[pts.length - 1].l = Math.min(pts[pts.length - 1].l, startPrice);
  }
  return pts;
}

function AssetChart({
  history,
  mode,
}: {
  history: CandlePoint[];
  mode: "line" | "candles";
}) {
  if (!history || history.length === 0) {
    return (
      <div className="h-28 flex items-center justify-center text-xs opacity-50 border border-white/10 rounded bg-black/30">
        Waiting for chart ticks...
      </div>
    );
  }

  const width = 520;
  const height = 112;
  const padX = 8;
  const padY = 10;

  const lows = history.map((d) => d.l);
  const highs = history.map((d) => d.h);
  const minVal = Math.min(...lows);
  const maxVal = Math.max(...highs);
  const span = Math.max(0.01, maxVal - minVal);

  const scaleY = (val: number) =>
    height - padY - ((val - minVal) / span) * (height - padY * 2);

  const stepX = (width - padX * 2) / Math.max(1, history.length - 1);
  const firstClose = history[0].c;
  const lastClose = history[history.length - 1].c;
  const trendingUp = lastClose >= firstClose;

  if (mode === "line") {
    const points = history
      .map((d, idx) => `${padX + idx * stepX},${scaleY(d.c)}`)
      .join(" ");

    return (
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-28 border border-white/10 rounded bg-black/40"
      >
        <polyline
          fill="none"
          stroke={trendingUp ? "#10b981" : "#f43f5e"}
          strokeWidth="2.2"
          points={points}
        />
      </svg>
    );
  }

  const candleSlot = (width - padX * 2) / history.length;
  const bodyWidth = Math.max(3, candleSlot * 0.62);

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full h-28 border border-white/10 rounded bg-black/40"
    >
      {history.map((c, idx) => {
        const cx = padX + idx * candleSlot + candleSlot / 2;
        const isBull = c.c >= c.o;
        const color = isBull ? "#10b981" : "#f43f5e";
        const topBody = scaleY(Math.max(c.o, c.c));
        const botBody = scaleY(Math.min(c.o, c.c));
        const bodyH = Math.max(2, botBody - topBody);

        return (
          <g key={idx}>
            <line
              x1={cx}
              y1={scaleY(c.h)}
              x2={cx}
              y2={scaleY(c.l)}
              stroke={color}
              strokeWidth="1.2"
            />
            <rect
              x={cx - bodyWidth / 2}
              y={topBody}
              width={bodyWidth}
              height={bodyH}
              fill={color}
            />
          </g>
        );
      })}
    </svg>
  );
}

export default function Home() {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [allUsers, setAllUsers] = useState<UserProfile[]>([]);
  const [assets, setAssets] = useState<MarketAsset[]>([]);
  const [chores, setChores] = useState<ChoreItem[]>([]);
  const [shopItems, setShopItems] = useState<ShopItem[]>([]);
  const [txLogs, setTxLogs] = useState<TxLog[]>([]);

  // Navigation & feed filter
  const [activeTab, setActiveTab] = useState<TabKey>("dashboard");
  const [feedFilter, setFeedFilter] = useState<FeedFilter>("all");

  // Two-step confirmation key for risky actions
  const [armedAction, setArmedAction] = useState<string | null>(null);

  // Auth form
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isRegister, setIsRegister] = useState(true);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  // Banking & P2P state
  const [recipientUid, setRecipientUid] = useState("");
  const [sendAmount, setSendAmount] = useState("");
  const [savingsAmount, setSavingsAmount] = useState("");
  const [loanAmount, setLoanAmount] = useState("");
  const [interestPct, setInterestPct] = useState("5");
  const [bankMsg, setBankMsg] = useState("");

  // Chores state
  const [choreTitle, setChoreTitle] = useState("");
  const [choreReward, setChoreReward] = useState("");

  // Item Shop state
  const [itemName, setItemName] = useState("");
  const [itemDesc, setItemDesc] = useState("");
  const [itemPrice, setItemPrice] = useState("");
  const [itemStock, setItemStock] = useState("");
  const [itemPerkType, setItemPerkType] = useState<"none" | "debt_relief" | "cash_bonus">("none");
  const [itemPerkValue, setItemPerkValue] = useState("");

  // Crypto market trade & chart view state
  const [tradeShares, setTradeShares] = useState<Record<string, string>>({});
  const [chartMode, setChartMode] = useState<"line" | "candles">("candles");
  const [autoTick, setAutoTick] = useState(true);

  // CEO / Admin controls state
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [newSymbol, setNewSymbol] = useState("");
  const [newName, setNewName] = useState("");
  const [newPrice, setNewPrice] = useState("");
  const [customPrices, setCustomPrices] = useState<Record<string, string>>({});

  const assetsRef = useRef<MarketAsset[]>([]);
  assetsRef.current = assets;

  useEffect(() => {
    if (!armedAction) return;
    const t = setTimeout(() => setArmedAction(null), 4000);
    return () => clearTimeout(t);
  }, [armedAction]);

  function runWithConfirm(key: string, fn: () => void | Promise<void>) {
    if (armedAction === key) {
      setArmedAction(null);
      void fn();
    } else {
      setArmedAction(key);
    }
  }

  useEffect(() => {
    let unsubProfile: (() => void) | undefined;

    const unsubAuth = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      if (unsubProfile) unsubProfile();

      if (currentUser) {
        const userRef = doc(db, "users", currentUser.uid);
        const snap = await getDoc(userRef);

        if (!snap.exists()) {
          await setDoc(userRef, {
            email: currentUser.email || "",
            balance: 0,
            savingsBalance: 0,
            loanDebt: 0,
            isAdmin: false,
            frozen: false,
            portfolio: {},
            portfolioMeta: {},
            inventory: {},
          });
        }

        unsubProfile = onSnapshot(userRef, (docSnap) => {
          if (docSnap.exists()) {
            setProfile({ uid: docSnap.id, ...(docSnap.data() as Omit<UserProfile, "uid">) });
          }
        });
      } else {
        setProfile(null);
      }
      setLoading(false);
    });

    return () => {
      unsubAuth();
      if (unsubProfile) unsubProfile();
    };
  }, []);

  useEffect(() => {
    if (!user) {
      setAllUsers([]);
      setAssets([]);
      setChores([]);
      setShopItems([]);
      setTxLogs([]);
      return;
    }

    const unsubUsers = onSnapshot(collection(db, "users"), (snapshot) => {
      setAllUsers(
        snapshot.docs.map((d) => ({
          uid: d.id,
          ...(d.data() as Omit<UserProfile, "uid">),
        }))
      );
    });

    const unsubAssets = onSnapshot(collection(db, "market"), (snapshot) => {
      setAssets(
        snapshot.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<MarketAsset, "id">),
        }))
      );
    });

    const unsubChores = onSnapshot(collection(db, "chores"), (snapshot) => {
      setChores(
        snapshot.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ChoreItem, "id">),
        }))
      );
    });

    const unsubShop = onSnapshot(collection(db, "shop_items"), (snapshot) => {
      setShopItems(
        snapshot.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ShopItem, "id">),
        }))
      );
    });

    const txQuery = query(
      collection(db, "transactions"),
      orderBy("createdAt", "desc"),
      limit(30)
    );
    const unsubTx = onSnapshot(txQuery, (snapshot) => {
      setTxLogs(
        snapshot.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<TxLog, "id">),
        }))
      );
    });

    return () => {
      unsubUsers();
      unsubAssets();
      unsubChores();
      unsubShop();
      unsubTx();
    };
  }, [user]);

  useEffect(() => {
    if (!user || !autoTick) return;

    const timer = setInterval(async () => {
      const currentAssets = assetsRef.current;
      if (currentAssets.length === 0) return;

      const target = currentAssets[Math.floor(Math.random() * currentAssets.length)];
      const baseHistory =
        target.history && target.history.length > 0
          ? target.history
          : makeSeedHistory(target.price);

      const prevPrice = target.price;
      const driftPct = (Math.random() - 0.49) * 0.035;
      const nextPrice = Math.max(0.01, Number((prevPrice * (1 + driftPct)).toFixed(2)));
      const wickHigh = Number(
        (Math.max(prevPrice, nextPrice) * (1 + Math.random() * 0.012)).toFixed(2)
      );
      const wickLow = Math.max(
        0.01,
        Number((Math.min(prevPrice, nextPrice) * (1 - Math.random() * 0.012)).toFixed(2))
      );

      const nextCandle: CandlePoint = {
        o: prevPrice,
        h: wickHigh,
        l: wickLow,
        c: nextPrice,
      };

      const trimmedHistory = [...baseHistory.slice(-29), nextCandle];

      try {
        await updateDoc(doc(db, "market", target.id), {
          price: nextPrice,
          history: trimmedHistory,
        });
      } catch {
        // Ignore transient write conflicts during rapid ticks
      }
    }, 4000);

    return () => clearInterval(timer);
  }, [user, autoTick]);

  async function logTx(text: string) {
    await addDoc(collection(db, "transactions"), {
      text,
      createdAt: serverTimestamp(),
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      if (isRegister) {
        await createUserWithEmailAndPassword(auth, email, password);
      } else {
        await signInWithEmailAndPassword(auth, email, password);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    }
  }

  // Chores actions
  async function handleCreateChore(e: React.FormEvent) {
    e.preventDefault();
    const reward = Number(choreReward);
    if (!choreTitle.trim() || reward <= 0 || isNaN(reward)) return;

    await addDoc(collection(db, "chores"), {
      title: choreTitle.trim(),
      reward,
      status: "open",
    });
    setChoreTitle("");
    setChoreReward("");
  }

  async function handleSubmitChore(chore: ChoreItem) {
    if (!profile) return;
    if (profile.frozen) return setBankMsg("Account frozen. Cannot submit chores.");

    await updateDoc(doc(db, "chores", chore.id), {
      status: "pending",
      claimedByUid: profile.uid,
      claimedByEmail: profile.email,
    });
    setBankMsg(`Submitted "${chore.title}" for approval.`);
  }

  async function handleApproveChore(chore: ChoreItem) {
    if (!chore.claimedByUid) return;

    await updateDoc(doc(db, "users", chore.claimedByUid), {
      balance: increment(chore.reward),
    });
    await deleteDoc(doc(db, "chores", chore.id));
    await logTx(
      `[CHORE PAID] ${chore.claimedByEmail} earned ${fmtMoney(chore.reward)} for "${chore.title}"`
    );
  }

  async function handleRejectChore(chore: ChoreItem) {
    await updateDoc(doc(db, "chores", chore.id), {
      status: "open",
      claimedByUid: "",
      claimedByEmail: "",
    });
  }

  // CEO Pay Savings Interest across all accounts with savings
  async function handlePaySavingsInterest() {
    setBankMsg("");
    const pct = Number(interestPct);
    if (!pct || isNaN(pct) || pct <= 0 || pct > 100) {
      return setBankMsg("Enter a valid interest rate between 1 and 100%.");
    }

    const batch = writeBatch(db);
    let payouts = 0;

    for (const u of allUsers) {
      const sav = Number(u.savingsBalance ?? 0);
      if (sav > 0) {
        const bonus = Number(((sav * pct) / 100).toFixed(2));
        if (bonus > 0) {
          batch.update(doc(db, "users", u.uid), {
            savingsBalance: Number((sav + bonus).toFixed(2)),
          });
          payouts += 1;
        }
      }
    }

    if (payouts === 0) {
      return setBankMsg("No players currently have savings to earn interest on.");
    }

    await batch.commit();
    await logTx(
      `[SAVINGS INTEREST] Paid ${pct}% interest to ${payouts} savings account${payouts === 1 ? "" : "s"}`
    );
    setBankMsg(`Paid ${pct}% savings interest to ${payouts} account${payouts === 1 ? "" : "s"}.`);
  }

  // Item Shop actions
  async function handleCreateShopItem(e: React.FormEvent) {
    e.preventDefault();
    const price = Number(itemPrice);
    const parsedStock = itemStock.trim() === "" ? -1 : Number(itemStock);
    const perkVal = itemPerkType === "none" ? 0 : Math.max(0, Number(itemPerkValue || 0));

    if (!itemName.trim() || price <= 0 || isNaN(price)) return;
    if (parsedStock !== -1 && (isNaN(parsedStock) || parsedStock < 0)) return;

    await addDoc(collection(db, "shop_items"), {
      name: itemName.trim(),
      description: itemDesc.trim(),
      price: Number(price.toFixed(2)),
      stock: parsedStock === -1 ? -1 : Math.floor(parsedStock),
      perkType: itemPerkType,
      perkValue: perkVal,
    });
    await logTx(`[SHOP] Listed "${itemName.trim()}" for ${fmtMoney(price)}`);
    setItemName("");
    setItemDesc("");
    setItemPrice("");
    setItemStock("");
    setItemPerkType("none");
    setItemPerkValue("");
  }

  async function handleRestockItem(item: ShopItem, delta: number) {
    if (item.stock < 0) return;
    const nextStock = Math.max(0, item.stock + delta);
    await updateDoc(doc(db, "shop_items", item.id), { stock: nextStock });
  }

  async function handleBuyShopItem(item: ShopItem) {
    setBankMsg("");
    if (!profile) return;
    if (profile.frozen) return setBankMsg("Account frozen. Shopping locked.");

    try {
      await runTransaction(db, async (tx) => {
        const userRef = doc(db, "users", profile.uid);
        const itemRef = doc(db, "shop_items", item.id);

        const [userSnap, itemSnap] = await Promise.all([tx.get(userRef), tx.get(itemRef)]);
        if (!userSnap.exists()) throw new Error("Account not found.");
        if (!itemSnap.exists()) throw new Error("Item no longer available.");

        const userData = userSnap.data();
        const itemData = itemSnap.data();

        if (userData.frozen) throw new Error("Account frozen.");

        const currentCash = Number(userData.balance ?? 0);
        const price = Number(itemData.price ?? 0);
        const stock = Number(itemData.stock ?? -1);

        if (stock === 0) throw new Error("Out of stock.");
        if (currentCash < price) throw new Error("Not enough cash.");

        const prevInv = userData.inventory?.[item.id];
        const prevCount = Number(prevInv?.count ?? 0);

        tx.update(userRef, {
          balance: Number((currentCash - price).toFixed(2)),
          [`inventory.${item.id}`]: {
            name: itemData.name,
            description: itemData.description || "",
            count: prevCount + 1,
            perkType: itemData.perkType || "none",
            perkValue: Number(itemData.perkValue ?? 0),
          },
        });

        if (stock > 0) {
          tx.update(itemRef, { stock: stock - 1 });
        }
      });

      await logTx(`${profile.email} bought "${item.name}" for ${fmtMoney(item.price)}`);
      setBankMsg(`Bought "${item.name}"! Check your Inventory below.`);
    } catch (err: unknown) {
      setBankMsg(err instanceof Error ? err.message : "Purchase failed.");
    }
  }

  async function handleRedeemItem(itemId: string, entry: InventoryEntry) {
    setBankMsg("");
    if (!profile) return;
    if (entry.count <= 0) return;

    const perkType = entry.perkType || "none";
    const perkValue = Number(entry.perkValue ?? 0);
    let perkSummary = "";

    try {
      await runTransaction(db, async (tx) => {
        const userRef = doc(db, "users", profile.uid);
        const snap = await tx.get(userRef);
        if (!snap.exists()) throw new Error("Account not found.");

        const data = snap.data();
        const curCount = Number(data.inventory?.[itemId]?.count ?? 0);
        if (curCount <= 0) throw new Error("No items left to redeem.");

        const updates: Record<string, unknown> = {
          [`inventory.${itemId}.count`]: curCount - 1,
        };

        if (perkType === "debt_relief" && perkValue > 0) {
          const curDebt = Number(data.loanDebt ?? 0);
          const cleared = Math.min(curDebt, perkValue);
          updates.loanDebt = Number((curDebt - cleared).toFixed(2));
          perkSummary = ` (cleared ${fmtMoney(cleared)} loan debt)`;
        } else if (perkType === "cash_bonus" && perkValue > 0) {
          const curCash = Number(data.balance ?? 0);
          updates.balance = Number((curCash + perkValue).toFixed(2));
          perkSummary = ` (+${fmtMoney(perkValue)} cash bonus)`;
        }

        tx.update(userRef, updates);
      });

      await logTx(`[REDEEMED] ${profile.email} redeemed "${entry.name}"${perkSummary}`);
      setBankMsg(`Redeemed "${entry.name}"${perkSummary}!`);
    } catch (err: unknown) {
      setBankMsg(err instanceof Error ? err.message : "Could not redeem item.");
    }
  }

  // P2P Transfer
  async function handleSendMoney(e: React.FormEvent) {
    e.preventDefault();
    setBankMsg("");
    if (!profile) return;
    if (profile.frozen) return setBankMsg("Account frozen. Transfers blocked.");

    const amt = Number(sendAmount);
    if (!recipientUid) return setBankMsg("Pick someone to send money to.");
    if (amt <= 0 || isNaN(amt)) return setBankMsg("Enter a valid amount.");
    if (amt > profile.balance) return setBankMsg("Not enough cash.");

    const target = allUsers.find((u) => u.uid === recipientUid);
    if (!target) return setBankMsg("Recipient not found.");

    try {
      await runTransaction(db, async (tx) => {
        const senderRef = doc(db, "users", profile.uid);
        const receiverRef = doc(db, "users", recipientUid);
        const senderSnap = await tx.get(senderRef);
        const receiverSnap = await tx.get(receiverRef);

        if (!senderSnap.exists() || !receiverSnap.exists()) {
          throw new Error("User record missing");
        }
        if (senderSnap.data().frozen) throw new Error("Account frozen");
        if ((senderSnap.data().balance ?? 0) < amt) {
          throw new Error("Insufficient funds");
        }

        tx.update(senderRef, { balance: increment(-amt) });
        tx.update(receiverRef, { balance: increment(amt) });
      });

      await logTx(`${profile.email} sent ${fmtMoney(amt)} to ${target.email}`);
      setSendAmount("");
      setBankMsg(`Sent ${fmtMoney(amt)} to ${target.email}`);
    } catch (err: unknown) {
      setBankMsg(err instanceof Error ? err.message : "Transfer failed");
    }
  }

  // Savings
  async function handleSavings(mode: "deposit" | "withdraw") {
    setBankMsg("");
    if (!profile) return;
    if (profile.frozen) return setBankMsg("Account frozen.");

    const amt = Number(savingsAmount);
    if (amt <= 0 || isNaN(amt)) return setBankMsg("Enter a valid savings amount.");

    if (mode === "deposit") {
      if (amt > profile.balance) return setBankMsg("Not enough cash to deposit.");
      await updateDoc(doc(db, "users", profile.uid), {
        balance: increment(-amt),
        savingsBalance: increment(amt),
      });
      await logTx(`${profile.email} deposited ${fmtMoney(amt)} to savings`);
      setBankMsg(`Moved ${fmtMoney(amt)} to savings.`);
    } else {
      if (amt > profile.savingsBalance) return setBankMsg("Not enough in savings.");
      await updateDoc(doc(db, "users", profile.uid), {
        savingsBalance: increment(-amt),
        balance: increment(amt),
      });
      await logTx(`${profile.email} withdrew ${fmtMoney(amt)} from savings`);
      setBankMsg(`Withdrew ${fmtMoney(amt)} from savings.`);
    }
    setSavingsAmount("");
  }

  // Loans
  async function handleLoan(mode: "borrow" | "repay") {
    setBankMsg("");
    if (!profile) return;
    if (profile.frozen) return setBankMsg("Account frozen.");

    const amt = Number(loanAmount);
    if (amt <= 0 || isNaN(amt)) return setBankMsg("Enter a valid loan amount.");

    if (mode === "borrow") {
      const debtAdded = Math.round(amt * 1.1);
      await updateDoc(doc(db, "users", profile.uid), {
        balance: increment(amt),
        loanDebt: increment(debtAdded),
      });
      await logTx(
        `${profile.email} borrowed ${fmtMoney(amt)} (added ${fmtMoney(debtAdded)} debt)`
      );
      setBankMsg(`Borrowed ${fmtMoney(amt)} (+10% fee = ${fmtMoney(debtAdded)} debt).`);
    } else {
      if (profile.loanDebt <= 0) return setBankMsg("You have no debt to pay off.");
      const payAmt = Math.min(amt, profile.loanDebt);
      if (payAmt > profile.balance) return setBankMsg("Not enough cash to repay.");

      await updateDoc(doc(db, "users", profile.uid), {
        balance: increment(-payAmt),
        loanDebt: increment(-payAmt),
      });
      await logTx(`${profile.email} repaid ${fmtMoney(payAmt)} of loan debt`);
      setBankMsg(`Paid off ${fmtMoney(payAmt)} of debt.`);
    }
    setLoanAmount("");
  }

  // Quick-fill crypto trade amount
  function fillBuyRatio(asset: MarketAsset, ratio: number) {
    if (!profile || asset.price <= 0) return;
    const spendable = profile.balance * ratio;
    const qty = Math.floor((spendable / asset.price) * 10000) / 10000;
    setTradeShares((prev) => ({
      ...prev,
      [asset.id]: qty > 0 ? String(qty) : "",
    }));
  }

  function fillSellAll(asset: MarketAsset) {
    const owned = Number((profile?.portfolio?.[asset.symbol] ?? 0).toFixed(4));
    setTradeShares((prev) => ({
      ...prev,
      [asset.id]: owned > 0 ? String(owned) : "",
    }));
  }

  // Buy / Sell Crypto Asset (atomic transaction + weighted avg buy price)
  async function handleTrade(asset: MarketAsset, side: "buy" | "sell") {
    setBankMsg("");
    if (!profile) return;
    if (profile.frozen) return setBankMsg("Account frozen. Trading locked.");

    const rawQty = Number(tradeShares[asset.id] || 0);
    const qty = Number(rawQty.toFixed(4));
    if (qty <= 0 || isNaN(qty)) return setBankMsg("Enter a valid coin amount.");

    const totalCost = Number((qty * asset.price).toFixed(2));
    if (totalCost <= 0) return setBankMsg("Trade value must be at least $0.01.");

    try {
      await runTransaction(db, async (tx) => {
        const userRef = doc(db, "users", profile.uid);
        const userSnap = await tx.get(userRef);
        if (!userSnap.exists()) throw new Error("Account not found.");

        const data = userSnap.data();
        if (data.frozen) throw new Error("Account frozen.");

        const currentCash = Number(data.balance ?? 0);
        const currentOwned = Number(data.portfolio?.[asset.symbol] ?? 0);
        const prevAvg = Number(data.portfolioMeta?.[asset.symbol]?.avgPrice ?? asset.price);

        if (side === "buy") {
          if (totalCost > currentCash) throw new Error("Not enough cash to buy.");
          const nextOwned = Number((currentOwned + qty).toFixed(4));
          const nextAvg =
            nextOwned > 0
              ? Number(
                  ((currentOwned * prevAvg + qty * asset.price) / nextOwned).toFixed(2)
                )
              : asset.price;

          tx.update(userRef, {
            balance: Number((currentCash - totalCost).toFixed(2)),
            [`portfolio.${asset.symbol}`]: nextOwned,
            [`portfolioMeta.${asset.symbol}.avgPrice`]: nextAvg,
          });
        } else {
          if (qty > currentOwned + 0.00001) {
            throw new Error(`You only own ${currentOwned} ${asset.symbol}.`);
          }
          const remaining = Math.max(0, Number((currentOwned - qty).toFixed(4)));
          const updates: Record<string, unknown> = {
            balance: Number((currentCash + totalCost).toFixed(2)),
            [`portfolio.${asset.symbol}`]: remaining,
          };
          if (remaining === 0) {
            updates[`portfolioMeta.${asset.symbol}.avgPrice`] = asset.price;
          }
          tx.update(userRef, updates);
        }
      });

      await logTx(
        `${profile.email} ${side === "buy" ? "bought" : "sold"} ${qty} ${asset.symbol} @ ${fmtMoney(asset.price)} (${fmtMoney(totalCost)})`
      );
      setBankMsg(
        `${side === "buy" ? "Bought" : "Sold"} ${qty} ${asset.symbol} for ${fmtMoney(totalCost)}.`
      );
      setTradeShares((prev) => ({ ...prev, [asset.id]: "" }));
    } catch (err: unknown) {
      setBankMsg(err instanceof Error ? err.message : "Trade failed.");
    }
  }

  // CEO Market Controls
  async function handleCreateAsset(e: React.FormEvent) {
    e.preventDefault();
    const sym = newSymbol.trim().toUpperCase();
    const price = Number(newPrice);
    if (!sym || !newName.trim() || price <= 0 || isNaN(price)) return;

    await setDoc(doc(db, "market", sym), {
      symbol: sym,
      name: newName.trim(),
      price,
      history: makeSeedHistory(price),
    });
    await logTx(`[CEO CRYPTO] Listed ${newName.trim()} ($${sym}) @ ${fmtMoney(price)}`);
    setNewSymbol("");
    setNewName("");
    setNewPrice("");
  }

  async function applyRiggedMove(
    asset: MarketAsset,
    nextPriceRaw: number,
    label: string
  ) {
    const nextPrice = Math.max(0.01, Number(nextPriceRaw.toFixed(2)));
    const baseHistory =
      asset.history && asset.history.length > 0
        ? asset.history
        : makeSeedHistory(asset.price);
    const prevPrice = asset.price;
    const candle: CandlePoint = {
      o: prevPrice,
      h: Number(Math.max(prevPrice, nextPrice).toFixed(2)),
      l: Math.max(0.01, Number(Math.min(prevPrice, nextPrice).toFixed(2))),
      c: nextPrice,
    };

    await updateDoc(doc(db, "market", asset.id), {
      price: nextPrice,
      history: [...baseHistory.slice(-29), candle],
    });
    await logTx(`[CEO RIG] ${asset.symbol} ${label} -> ${fmtMoney(nextPrice)}`);
  }

  async function handleResetChart(asset: MarketAsset) {
    await updateDoc(doc(db, "market", asset.id), {
      history: makeSeedHistory(asset.price),
    });
    setBankMsg(`Reset chart history for $${asset.symbol}.`);
  }

  async function setExactAssetPrice(asset: MarketAsset) {
    const val = Number(customPrices[asset.id]);
    if (val <= 0 || isNaN(val)) return;
    await applyRiggedMove(asset, val, `SET TO ${fmtMoney(val)}`);
    setCustomPrices((prev) => ({ ...prev, [asset.id]: "" }));
  }

  // CEO User Controls
  async function adjustField(
    targetUid: string,
    field: "balance" | "savingsBalance" | "loanDebt",
    delta: number
  ) {
    if (!delta || isNaN(delta)) return;
    await updateDoc(doc(db, "users", targetUid), {
      [field]: increment(delta),
    });
  }

  async function setExactBalance(targetUid: string, exact: number) {
    if (isNaN(exact)) return;
    await updateDoc(doc(db, "users", targetUid), {
      balance: exact,
    });
  }

  async function toggleFreeze(targetUid: string, currentFrozen?: boolean) {
    await updateDoc(doc(db, "users", targetUid), {
      frozen: !currentFrozen,
    });
  }

  if (loading) {
    return <main className="min-h-screen flex items-center justify-center">Loading...</main>;
  }

  if (!user) {
    return (
      <main className="min-h-screen flex items-center justify-center p-6">
        <form onSubmit={handleSubmit} className="w-full max-w-sm space-y-4 border p-6 rounded-lg">
          <h1 className="text-xl font-bold">
            {isRegister ? "Create Account" : "Sign In"}
          </h1>
          <input
            type="email"
            placeholder="Email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full border p-2 rounded text-black bg-white"
            required
          />
          <input
            type="password"
            placeholder="Password (6+ chars)"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full border p-2 rounded text-black bg-white"
            required
          />
          {error && <p className="text-red-500 text-sm">{error}</p>}
          <button
            type="submit"
            className="w-full bg-blue-600 text-white py-2 rounded font-medium"
          >
            {isRegister ? "Sign Up ($0 Start)" : "Log In"}
          </button>
          <button
            type="button"
            onClick={() => setIsRegister(!isRegister)}
            className="w-full text-sm underline"
          >
            {isRegister ? "Already have an account? Log in" : "Need an account? Sign up"}
          </button>
        </form>
      </main>
    );
  }

  const calcPortfolioValue = (u?: UserProfile | null) =>
    Number(
      assets
        .reduce((sum, asset) => {
          const qty = u?.portfolio?.[asset.symbol] ?? 0;
          return sum + qty * asset.price;
        }, 0)
        .toFixed(2)
    );

  const calcNetWorth = (u?: UserProfile | null) =>
    Number(
      (
        (u?.balance ?? 0) +
        (u?.savingsBalance ?? 0) +
        calcPortfolioValue(u) -
        (u?.loanDebt ?? 0)
      ).toFixed(2)
    );

  const otherUsers = allUsers.filter((u) => u.uid !== profile?.uid);
  const portfolioValue = calcPortfolioValue(profile);
  const netWorth = calcNetWorth(profile);

  const ownedInventory = Object.entries(profile?.inventory ?? {}).filter(
    ([, entry]) => (entry?.count ?? 0) > 0
  );

  const rankedUsers = [...allUsers].sort((a, b) => calcNetWorth(b) - calcNetWorth(a));

  const visibleTxLogs =
    feedFilter === "all"
      ? txLogs
      : txLogs.filter((tx) => classifyTx(tx.text) === feedFilter);

  return (
    <main className="min-h-screen p-6 max-w-3xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between border-b pb-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold">Virtual Economy</h1>
            {profile?.isAdmin && (
              <span className="text-xs bg-amber-500 text-black font-bold px-2 py-0.5 rounded">
                CEO / GOD MODE
              </span>
            )}
          </div>
          <p className="text-sm opacity-75">{profile?.email}</p>
        </div>
        <button
          onClick={() => signOut(auth)}
          className="border px-3 py-1 rounded text-sm"
        >
          Sign Out
        </button>
      </div>

      {/* Navigation Tabs */}
      <nav className="flex flex-wrap gap-2 border-b border-white/15 pb-3">
        <button
          type="button"
          onClick={() => setActiveTab("dashboard")}
          className={`px-4 py-2 rounded-lg text-sm font-semibold transition ${
            activeTab === "dashboard"
              ? "bg-white text-black"
              : "border border-white/20 hover:bg-white/10"
          }`}
        >
          Dashboard
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("crypto")}
          className={`px-4 py-2 rounded-lg text-sm font-semibold transition flex items-center gap-2 ${
            activeTab === "crypto"
              ? "bg-emerald-500 text-black"
              : "border border-white/20 hover:bg-white/10"
          }`}
        >
          <span>Crypto Market</span>
          <span className="text-xs opacity-80">({fmtMoney(portfolioValue)})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("shop")}
          className={`px-4 py-2 rounded-lg text-sm font-semibold transition flex items-center gap-2 ${
            activeTab === "shop"
              ? "bg-amber-400 text-black"
              : "border border-white/20 hover:bg-white/10"
          }`}
        >
          <span>Item Shop</span>
          <span className="text-xs opacity-80">({shopItems.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("leaderboard")}
          className={`px-4 py-2 rounded-lg text-sm font-semibold transition ${
            activeTab === "leaderboard"
              ? "bg-blue-500 text-white"
              : "border border-white/20 hover:bg-white/10"
          }`}
        >
          Leaderboard
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("activity")}
          className={`px-4 py-2 rounded-lg text-sm font-semibold transition ${
            activeTab === "activity"
              ? "bg-violet-500 text-white"
              : "border border-white/20 hover:bg-white/10"
          }`}
        >
          Activity
        </button>
      </nav>

      {profile?.frozen && (
        <div className="bg-red-950 border border-red-500 text-red-200 p-4 rounded-lg text-sm">
          Your account is currently frozen by the CEO. Outgoing transfers, banking, trades, and shopping are locked.
        </div>
      )}

      {/* Chores / Bounties Board (Always visible right on top of Balance) */}
      <section className="border-2 border-amber-400/70 rounded-lg p-5 space-y-4 bg-amber-500/5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="font-bold text-lg text-amber-300">Chores &amp; Bounties</h2>
            <p className="text-xs opacity-75">
              Complete tasks for cash payouts approved by the CEO.
            </p>
          </div>
          <span className="px-2.5 py-1 text-xs font-extrabold rounded bg-amber-400 text-black">
            {chores.length} Open
          </span>
        </div>

        {profile?.isAdmin && (
          <form onSubmit={handleCreateChore} className="flex flex-wrap gap-2">
            <input
              type="text"
              placeholder="Chore title (e.g. Wash dishes)"
              value={choreTitle}
              onChange={(e) => setChoreTitle(e.target.value)}
              className="border p-1.5 rounded text-xs text-black bg-white flex-1 min-w-44"
              required
            />
            <input
              type="number"
              placeholder="Payout ($)"
              value={choreReward}
              onChange={(e) => setChoreReward(e.target.value)}
              className="border p-1.5 rounded text-xs text-black bg-white w-28"
              required
            />
            <button
              type="submit"
              className="bg-amber-500 text-black font-bold text-xs px-3 py-1.5 rounded"
            >
              + Post Chore
            </button>
          </form>
        )}

        {chores.length === 0 ? (
          <p className="text-xs opacity-60">No chores posted right now.</p>
        ) : (
          <div className="space-y-2">
            {chores.map((chore) => (
              <div
                key={chore.id}
                className="border rounded p-3 flex flex-wrap items-center justify-between gap-2 bg-white/5"
              >
                <div>
                  <p className="text-sm font-semibold">
                    {chore.title}{" "}
                    <span className="text-emerald-400 font-bold">
                      +{fmtMoney(chore.reward)}
                    </span>
                  </p>
                  <p className="text-xs opacity-75">
                    {chore.status === "open"
                      ? "Available"
                      : `Pending approval from ${chore.claimedByEmail}`}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {chore.status === "open" && (
                    <button
                      disabled={profile?.frozen}
                      onClick={() => handleSubmitChore(chore)}
                      className="bg-blue-600 disabled:opacity-40 text-white text-xs px-3 py-1.5 rounded font-medium"
                    >
                      Mark Done
                    </button>
                  )}

                  {profile?.isAdmin && chore.status === "pending" && (
                    <>
                      <button
                        onClick={() => handleApproveChore(chore)}
                        className="bg-emerald-600 text-white text-xs px-3 py-1.5 rounded font-medium"
                      >
                        Approve &amp; Pay
                      </button>
                      <button
                        onClick={() => handleRejectChore(chore)}
                        className="bg-rose-600 text-white text-xs px-3 py-1.5 rounded font-medium"
                      >
                        Reject
                      </button>
                    </>
                  )}

                  {profile?.isAdmin && (
                    <button
                      onClick={() =>
                        runWithConfirm(`del-chore-${chore.id}`, () =>
                          deleteDoc(doc(db, "chores", chore.id))
                        )
                      }
                      className={`text-xs px-2 py-1 rounded ${
                        armedAction === `del-chore-${chore.id}`
                          ? "bg-rose-600 text-white font-bold"
                          : "opacity-60 hover:opacity-100"
                      }`}
                    >
                      {armedAction === `del-chore-${chore.id}` ? "Confirm?" : "Delete"}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Personal Wallet Summary */}
      <div className="border rounded-lg p-6 space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <p className="text-sm opacity-75">Cash Balance</p>
            <p className="text-3xl font-bold">{fmtMoney(profile?.balance ?? 0)}</p>
          </div>
          <div className="text-right">
            <p className="text-xs opacity-60">Net Worth</p>
            <p className="text-base font-semibold">{fmtMoney(netWorth)}</p>
          </div>
        </div>
        <p className="text-xs opacity-75">
          Savings: {fmtMoney(profile?.savingsBalance ?? 0)} • Crypto Portfolio:{" "}
          {fmtMoney(portfolioValue)} • Loan Debt: {fmtMoney(profile?.loanDebt ?? 0)}
        </p>
      </div>

      {bankMsg && (
        <div className="border border-blue-500/50 bg-blue-950/40 text-blue-200 px-4 py-2 rounded text-sm">
          {bankMsg}
        </div>
      )}

      {/* ==================== DASHBOARD TAB ==================== */}
      {activeTab === "dashboard" && (
        <>
          {/* P2P Transfers, Savings & Loans */}
          <div className="grid md:grid-cols-3 gap-4">
            <form onSubmit={handleSendMoney} className="border rounded-lg p-4 space-y-3">
              <h2 className="font-bold text-sm">Send Money (P2P)</h2>
              <select
                value={recipientUid}
                onChange={(e) => setRecipientUid(e.target.value)}
                className="w-full border p-2 rounded text-sm text-black bg-white"
              >
                <option value="">Select player...</option>
                {otherUsers.map((u) => (
                  <option key={u.uid} value={u.uid}>
                    {u.email}
                  </option>
                ))}
              </select>
              <input
                type="number"
                step="any"
                placeholder="Amount ($)"
                value={sendAmount}
                onChange={(e) => setSendAmount(e.target.value)}
                className="w-full border p-2 rounded text-sm text-black bg-white"
              />
              <button
                type="submit"
                disabled={profile?.frozen}
                className="w-full bg-emerald-600 disabled:opacity-40 text-white py-2 rounded text-sm font-medium"
              >
                Send Cash
              </button>
            </form>

            <div className="border rounded-lg p-4 space-y-3">
              <h2 className="font-bold text-sm">Savings Vault</h2>
              <p className="text-xs opacity-75">
                Stored: {fmtMoney(profile?.savingsBalance ?? 0)}
              </p>
              <input
                type="number"
                step="any"
                placeholder="Amount ($)"
                value={savingsAmount}
                onChange={(e) => setSavingsAmount(e.target.value)}
                className="w-full border p-2 rounded text-sm text-black bg-white"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={profile?.frozen}
                  onClick={() => handleSavings("deposit")}
                  className="flex-1 bg-blue-600 disabled:opacity-40 text-white py-2 rounded text-xs font-medium"
                >
                  Deposit
                </button>
                <button
                  type="button"
                  disabled={profile?.frozen}
                  onClick={() => handleSavings("withdraw")}
                  className="flex-1 border disabled:opacity-40 py-2 rounded text-xs font-medium"
                >
                  Withdraw
                </button>
              </div>
            </div>

            <div className="border rounded-lg p-4 space-y-3">
              <h2 className="font-bold text-sm">Loans (10% Fee)</h2>
              <p className="text-xs opacity-75">
                Debt: {fmtMoney(profile?.loanDebt ?? 0)}
              </p>
              <input
                type="number"
                step="any"
                placeholder="Amount ($)"
                value={loanAmount}
                onChange={(e) => setLoanAmount(e.target.value)}
                className="w-full border p-2 rounded text-sm text-black bg-white"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={profile?.frozen}
                  onClick={() => handleLoan("borrow")}
                  className="flex-1 bg-amber-600 disabled:opacity-40 text-white py-2 rounded text-xs font-medium"
                >
                  Borrow
                </button>
                <button
                  type="button"
                  disabled={profile?.frozen}
                  onClick={() => handleLoan("repay")}
                  className="flex-1 border disabled:opacity-40 py-2 rounded text-xs font-medium"
                >
                  Repay
                </button>
              </div>
            </div>
          </div>

          {/* CEO Player Controls & Savings Interest */}
          {profile?.isAdmin && (
            <section className="border border-amber-500/50 rounded-lg p-6 space-y-5">
              <div>
                <h2 className="text-lg font-bold text-amber-400">
                  CEO Central Bank — Player Accounts
                </h2>
                <p className="text-xs opacity-75">
                  Pay savings interest, adjust balances, or freeze player accounts.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 border-b border-white/10 pb-4">
                <span className="text-xs font-semibold text-amber-300">Savings Interest:</span>
                <input
                  type="number"
                  step="0.5"
                  placeholder="%"
                  value={interestPct}
                  onChange={(e) => setInterestPct(e.target.value)}
                  className="border p-1.5 rounded text-xs text-black bg-white w-20"
                />
                <button
                  type="button"
                  onClick={() =>
                    runWithConfirm("pay-interest", handlePaySavingsInterest)
                  }
                  className={`text-xs px-3 py-1.5 rounded font-bold ${
                    armedAction === "pay-interest"
                      ? "bg-rose-600 text-white"
                      : "bg-amber-500 text-black"
                  }`}
                >
                  {armedAction === "pay-interest"
                    ? `Confirm ${interestPct}% Payout?`
                    : "Pay Interest to All"}
                </button>
              </div>

              <div className="space-y-4">
                {allUsers.map((u) => {
                  const val = Number(amounts[u.uid] || 0);
                  const freezeKey = `freeze-${u.uid}`;
                  return (
                    <div
                      key={u.uid}
                      className="border rounded-lg p-4 space-y-3 bg-white/5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="font-semibold">
                            {u.email}{" "}
                            {u.isAdmin && (
                              <span className="text-xs text-amber-400">(CEO)</span>
                            )}
                            {u.frozen && (
                              <span className="text-xs text-red-400 ml-2">[FROZEN]</span>
                            )}
                          </p>
                          <p className="text-xs opacity-75">
                            Cash: {fmtMoney(u.balance)} • Savings:{" "}
                            {fmtMoney(u.savingsBalance)} • Debt: {fmtMoney(u.loanDebt)}
                          </p>
                        </div>
                        <button
                          onClick={() =>
                            runWithConfirm(freezeKey, () =>
                              toggleFreeze(u.uid, u.frozen)
                            )
                          }
                          className={`text-xs px-3 py-1 rounded font-medium ${
                            armedAction === freezeKey
                              ? "bg-amber-400 text-black font-bold"
                              : u.frozen
                              ? "bg-emerald-600 text-white"
                              : "bg-red-600 text-white"
                          }`}
                        >
                          {armedAction === freezeKey
                            ? u.frozen
                              ? "Confirm Unfreeze?"
                              : "Confirm Freeze?"
                            : u.frozen
                            ? "Unfreeze"
                            : "Freeze Account"}
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="number"
                          placeholder="Amount ($)"
                          value={amounts[u.uid] || ""}
                          onChange={(e) =>
                            setAmounts((prev) => ({ ...prev, [u.uid]: e.target.value }))
                          }
                          className="border p-1.5 rounded text-sm text-black bg-white w-32"
                        />
                        <button
                          onClick={() => adjustField(u.uid, "balance", val)}
                          className="bg-emerald-600 text-white text-xs px-3 py-2 rounded font-medium"
                        >
                          + Cash
                        </button>
                        <button
                          onClick={() => adjustField(u.uid, "balance", -val)}
                          className="bg-rose-600 text-white text-xs px-3 py-2 rounded font-medium"
                        >
                          - Cash
                        </button>
                        <button
                          onClick={() => setExactBalance(u.uid, val)}
                          className="border text-xs px-3 py-2 rounded"
                        >
                          Set Cash
                        </button>
                        <button
                          onClick={() => adjustField(u.uid, "savingsBalance", val)}
                          className="bg-blue-600 text-white text-xs px-3 py-2 rounded font-medium"
                        >
                          + Savings
                        </button>
                        <button
                          onClick={() => adjustField(u.uid, "savingsBalance", -val)}
                          className="bg-sky-800 text-white text-xs px-3 py-2 rounded font-medium"
                        >
                          - Savings
                        </button>
                        <button
                          onClick={() => adjustField(u.uid, "loanDebt", val)}
                          className="bg-amber-600 text-white text-xs px-3 py-2 rounded font-medium"
                        >
                          + Debt
                        </button>
                        <button
                          onClick={() => adjustField(u.uid, "loanDebt", -val)}
                          className="bg-orange-800 text-white text-xs px-3 py-2 rounded font-medium"
                        >
                          - Debt
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </>
      )}

      {/* ==================== CRYPTO MARKET TAB ==================== */}
      {activeTab === "crypto" && (
        <>
          <section className="border rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-bold text-lg">Live Crypto Exchange</h2>
                <p className="text-xs opacity-75">
                  Auto-ticks every 4s • Portfolio Value: {fmtMoney(portfolioValue)}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setChartMode("candles")}
                  className={`text-xs px-2.5 py-1 rounded border ${
                    chartMode === "candles" ? "bg-white text-black font-bold" : ""
                  }`}
                >
                  Candles
                </button>
                <button
                  type="button"
                  onClick={() => setChartMode("line")}
                  className={`text-xs px-2.5 py-1 rounded border ${
                    chartMode === "line" ? "bg-white text-black font-bold" : ""
                  }`}
                >
                  Line
                </button>
                {profile?.isAdmin && (
                  <button
                    type="button"
                    onClick={() => setAutoTick((v) => !v)}
                    className={`text-xs px-2.5 py-1 rounded font-medium ${
                      autoTick ? "bg-emerald-700 text-white" : "bg-zinc-700 text-white"
                    }`}
                  >
                    Auto-Tick: {autoTick ? "ON" : "OFF"}
                  </button>
                )}
              </div>
            </div>

            {assets.length === 0 ? (
              <p className="text-xs opacity-60">
                No crypto coins listed yet.{" "}
                {profile?.isAdmin && "List your first coin in CEO Market Rigging below."}
              </p>
            ) : (
              <div className="space-y-4">
                {assets.map((asset) => {
                  const owned = Number((profile?.portfolio?.[asset.symbol] ?? 0).toFixed(4));
                  const ownedValue = Number((owned * asset.price).toFixed(2));
                  const avgBuy = profile?.portfolioMeta?.[asset.symbol]?.avgPrice;
                  const costBasis = owned > 0 && avgBuy ? owned * avgBuy : 0;
                  const unrealizedPnl = owned > 0 && avgBuy ? ownedValue - costBasis : 0;
                  const unrealizedPct =
                    costBasis > 0 ? ((unrealizedPnl / costBasis) * 100).toFixed(1) : "0.0";
                  const pnlUp = unrealizedPnl >= 0;

                  const hist =
                    asset.history && asset.history.length > 0
                      ? asset.history
                      : makeSeedHistory(asset.price);
                  const openRef = hist[0]?.c ?? asset.price;
                  const pctChange =
                    openRef > 0
                      ? (((asset.price - openRef) / openRef) * 100).toFixed(1)
                      : "0.0";
                  const isPos = Number(pctChange) >= 0;

                  const enteredQty = Number(tradeShares[asset.id] || 0);
                  const orderEst =
                    enteredQty > 0 && !isNaN(enteredQty)
                      ? Number((enteredQty * asset.price).toFixed(2))
                      : 0;

                  return (
                    <div
                      key={asset.id}
                      className="border rounded-lg p-4 space-y-3 bg-white/5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-0.5">
                          <p className="font-bold text-base">
                            ${asset.symbol}{" "}
                            <span className="font-normal text-sm opacity-75">
                              ({asset.name})
                            </span>
                          </p>
                          <p className="text-xs opacity-85">
                            Price:{" "}
                            <span className="font-bold">{fmtMoney(asset.price)}</span>{" "}
                            <span className={isPos ? "text-emerald-400" : "text-rose-400"}>
                              ({isPos ? `+${pctChange}%` : `${pctChange}%`})
                            </span>
                          </p>
                          <p className="text-xs opacity-75">
                            Holdings:{" "}
                            <span className="font-semibold">
                              {owned} {asset.symbol}
                            </span>{" "}
                            ({fmtMoney(ownedValue)})
                          </p>
                          {owned > 0 && avgBuy && (
                            <p className="text-xs opacity-80">
                              Avg Buy: {fmtMoney(avgBuy)} • P&amp;L:{" "}
                              <span
                                className={
                                  pnlUp ? "text-emerald-400 font-semibold" : "text-rose-400 font-semibold"
                                }
                              >
                                {pnlUp ? "+" : ""}
                                {fmtMoney(unrealizedPnl)} ({pnlUp ? `+${unrealizedPct}%` : `${unrealizedPct}%`})
                              </span>
                            </p>
                          )}
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex items-center gap-2">
                            <input
                              type="number"
                              step="any"
                              min="0"
                              placeholder="Coins"
                              value={tradeShares[asset.id] || ""}
                              onChange={(e) =>
                                setTradeShares((prev) => ({
                                  ...prev,
                                  [asset.id]: e.target.value,
                                }))
                              }
                              className="border p-1.5 rounded text-xs text-black bg-white w-24"
                            />
                            <button
                              disabled={profile?.frozen}
                              onClick={() => handleTrade(asset, "buy")}
                              className="bg-emerald-600 disabled:opacity-40 text-white text-xs px-3 py-1.5 rounded font-medium"
                            >
                              Buy
                            </button>
                            <button
                              disabled={profile?.frozen || owned <= 0}
                              onClick={() => handleTrade(asset, "sell")}
                              className="bg-rose-600 disabled:opacity-40 text-white text-xs px-3 py-1.5 rounded font-medium"
                            >
                              Sell
                            </button>
                          </div>

                          <div className="flex flex-wrap items-center gap-1 text-[11px]">
                            <button
                              type="button"
                              onClick={() => fillBuyRatio(asset, 0.25)}
                              className="border border-white/20 px-1.5 py-0.5 rounded hover:bg-white/10"
                            >
                              25% Cash
                            </button>
                            <button
                              type="button"
                              onClick={() => fillBuyRatio(asset, 0.5)}
                              className="border border-white/20 px-1.5 py-0.5 rounded hover:bg-white/10"
                            >
                              50% Cash
                            </button>
                            <button
                              type="button"
                              onClick={() => fillBuyRatio(asset, 1)}
                              className="border border-white/20 px-1.5 py-0.5 rounded hover:bg-white/10"
                            >
                              Max Buy
                            </button>
                            {owned > 0 && (
                              <button
                                type="button"
                                onClick={() => fillSellAll(asset)}
                                className="border border-rose-400/40 text-rose-300 px-1.5 py-0.5 rounded hover:bg-rose-500/10"
                              >
                                Sell All
                              </button>
                            )}
                          </div>

                          {orderEst > 0 && (
                            <p className="text-[11px] opacity-75">
                              Order value:{" "}
                              <span className="font-semibold">{fmtMoney(orderEst)}</span>
                            </p>
                          )}
                        </div>
                      </div>

                      <AssetChart history={hist} mode={chartMode} />
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* CEO Crypto Market Rigging */}
          {profile?.isAdmin && (
            <section className="border border-amber-500/50 rounded-lg p-6 space-y-4">
              <div>
                <h2 className="text-lg font-bold text-amber-400">
                  CEO Crypto Market Rigging
                </h2>
                <p className="text-xs opacity-75">
                  List new coins, pump/dump prices, reset charts, or set exact values.
                </p>
              </div>

              <form onSubmit={handleCreateAsset} className="flex flex-wrap gap-2">
                <input
                  type="text"
                  placeholder="Ticker (e.g. MULA)"
                  value={newSymbol}
                  onChange={(e) => setNewSymbol(e.target.value)}
                  className="border p-1.5 rounded text-xs text-black bg-white w-36"
                  required
                />
                <input
                  type="text"
                  placeholder="Name (e.g. Mula Coin)"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="border p-1.5 rounded text-xs text-black bg-white w-44"
                  required
                />
                <input
                  type="number"
                  step="0.01"
                  placeholder="Start Price ($)"
                  value={newPrice}
                  onChange={(e) => setNewPrice(e.target.value)}
                  className="border p-1.5 rounded text-xs text-black bg-white w-32"
                  required
                />
                <button
                  type="submit"
                  className="bg-amber-500 text-black font-bold text-xs px-3 py-1.5 rounded"
                >
                  + List Coin
                </button>
              </form>

              <div className="space-y-2">
                {assets.map((asset) => {
                  const rugKey = `rug-${asset.id}`;
                  const delistKey = `delist-${asset.id}`;
                  return (
                    <div
                      key={asset.id}
                      className="border rounded p-3 flex flex-wrap items-center justify-between gap-2 bg-white/5"
                    >
                      <p className="text-xs font-bold">
                        ${asset.symbol}: {fmtMoney(asset.price)}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          onClick={() =>
                            applyRiggedMove(asset, asset.price * 1.25, "PUMPED +25%")
                          }
                          className="bg-emerald-600 text-white text-xs px-2.5 py-1 rounded"
                        >
                          +25% Pump
                        </button>
                        <button
                          onClick={() =>
                            applyRiggedMove(asset, asset.price * 0.75, "DUMPED -25%")
                          }
                          className="bg-rose-600 text-white text-xs px-2.5 py-1 rounded"
                        >
                          -25% Dump
                        </button>
                        <button
                          onClick={() =>
                            runWithConfirm(rugKey, () =>
                              applyRiggedMove(asset, asset.price * 0.1, "RUG PULLED -90%")
                            )
                          }
                          className={`text-white text-xs px-2.5 py-1 rounded font-bold ${
                            armedAction === rugKey
                              ? "bg-amber-500 text-black"
                              : "bg-red-900 border border-red-500"
                          }`}
                        >
                          {armedAction === rugKey ? "Confirm Rug (-90%)?" : "Rug Pull (-90%)"}
                        </button>
                        <input
                          type="number"
                          step="0.01"
                          placeholder="Exact $"
                          value={customPrices[asset.id] || ""}
                          onChange={(e) =>
                            setCustomPrices((prev) => ({
                              ...prev,
                              [asset.id]: e.target.value,
                            }))
                          }
                          className="border p-1 rounded text-xs text-black bg-white w-20"
                        />
                        <button
                          onClick={() => setExactAssetPrice(asset)}
                          className="border text-xs px-2 py-1 rounded"
                        >
                          Set
                        </button>
                        <button
                          onClick={() => handleResetChart(asset)}
                          className="border text-xs px-2 py-1 rounded opacity-80 hover:opacity-100"
                        >
                          Reset Chart
                        </button>
                        <button
                          onClick={() =>
                            runWithConfirm(delistKey, () =>
                              deleteDoc(doc(db, "market", asset.id))
                            )
                          }
                          className={`text-xs px-1.5 py-1 rounded ${
                            armedAction === delistKey
                              ? "bg-rose-600 text-white font-bold"
                              : "opacity-60 hover:opacity-100"
                          }`}
                        >
                          {armedAction === delistKey ? "Confirm?" : "Delist"}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </>
      )}

      {/* ==================== ITEM SHOP TAB ==================== */}
      {activeTab === "shop" && (
        <>
          <section className="border rounded-lg p-5 space-y-4">
            <div>
              <h2 className="font-bold text-lg">Item Shop</h2>
              <p className="text-xs opacity-75">
                Buy items and perks with cash, then redeem them from your inventory.
              </p>
            </div>

            {shopItems.length === 0 ? (
              <p className="text-xs opacity-60">
                No items in the shop right now.{" "}
                {profile?.isAdmin && "Add items below as CEO."}
              </p>
            ) : (
              <div className="grid sm:grid-cols-2 gap-3">
                {shopItems.map((item) => {
                  const soldOut = item.stock === 0;
                  const canAfford = (profile?.balance ?? 0) >= item.price;
                  const delKey = `del-shop-${item.id}`;
                  const perkLabel =
                    item.perkType === "debt_relief" && (item.perkValue ?? 0) > 0
                      ? `Perk: Clears ${fmtMoney(item.perkValue ?? 0)} loan debt on redeem`
                      : item.perkType === "cash_bonus" && (item.perkValue ?? 0) > 0
                      ? `Perk: Grants +${fmtMoney(item.perkValue ?? 0)} cash on redeem`
                      : null;

                  return (
                    <div
                      key={item.id}
                      className="border rounded-lg p-4 flex flex-col justify-between gap-3 bg-white/5"
                    >
                      <div className="space-y-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <h3 className="font-bold text-sm">{item.name}</h3>
                          <span className="text-emerald-400 font-bold text-sm">
                            {fmtMoney(item.price)}
                          </span>
                        </div>
                        {item.description && (
                          <p className="text-xs opacity-75">{item.description}</p>
                        )}
                        {perkLabel && (
                          <p className="text-[11px] text-amber-300 font-medium">{perkLabel}</p>
                        )}
                        <p className="text-[11px] opacity-60">
                          {item.stock < 0
                            ? "Stock: Unlimited"
                            : soldOut
                            ? "Out of stock"
                            : `Stock: ${item.stock}`}
                        </p>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1">
                        <button
                          type="button"
                          disabled={profile?.frozen || soldOut || !canAfford}
                          onClick={() => handleBuyShopItem(item)}
                          className="bg-amber-500 disabled:opacity-40 text-black text-xs font-bold px-3 py-1.5 rounded"
                        >
                          {soldOut ? "Sold Out" : canAfford ? "Buy Item" : "Need Cash"}
                        </button>

                        {profile?.isAdmin && (
                          <div className="flex items-center gap-1.5">
                            {item.stock >= 0 && (
                              <button
                                type="button"
                                onClick={() => handleRestockItem(item, 5)}
                                className="border text-xs px-2 py-1 rounded hover:bg-white/10"
                              >
                                +5 Stock
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                runWithConfirm(delKey, () =>
                                  deleteDoc(doc(db, "shop_items", item.id))
                                )
                              }
                              className={`text-xs px-1.5 py-1 rounded ${
                                armedAction === delKey
                                  ? "bg-rose-600 text-white font-bold"
                                  : "text-rose-400 hover:underline"
                              }`}
                            >
                              {armedAction === delKey ? "Confirm?" : "Delete"}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Player Inventory */}
          <section className="border rounded-lg p-5 space-y-3">
            <div>
              <h2 className="font-bold text-sm">My Inventory</h2>
              <p className="text-xs opacity-75">
                Items you own. Click Redeem to use one (and trigger any attached perk).
              </p>
            </div>

            {ownedInventory.length === 0 ? (
              <p className="text-xs opacity-60">Your inventory is empty.</p>
            ) : (
              <div className="space-y-2">
                {ownedInventory.map(([itemId, entry]) => (
                  <div
                    key={itemId}
                    className="border rounded p-3 flex items-center justify-between gap-2 bg-white/5"
                  >
                    <div>
                      <p className="text-sm font-semibold">
                        {entry.name}{" "}
                        <span className="text-xs text-amber-300 font-bold">
                          x{entry.count}
                        </span>
                      </p>
                      {entry.description && (
                        <p className="text-xs opacity-75">{entry.description}</p>
                      )}
                      {entry.perkType === "debt_relief" && (entry.perkValue ?? 0) > 0 && (
                        <p className="text-[11px] text-amber-300">
                          Clears {fmtMoney(entry.perkValue ?? 0)} loan debt
                        </p>
                      )}
                      {entry.perkType === "cash_bonus" && (entry.perkValue ?? 0) > 0 && (
                        <p className="text-[11px] text-emerald-300">
                          Grants +{fmtMoney(entry.perkValue ?? 0)} cash
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRedeemItem(itemId, entry)}
                      className="bg-blue-600 text-white text-xs font-medium px-3 py-1.5 rounded"
                    >
                      Redeem
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* CEO Shop Management */}
          {profile?.isAdmin && (
            <section className="border border-amber-500/50 rounded-lg p-6 space-y-3">
              <div>
                <h2 className="text-lg font-bold text-amber-400">
                  CEO Item Shop Manager
                </h2>
                <p className="text-xs opacity-75">
                  Leave Stock blank for unlimited stock. Optional perks trigger automatically on Redeem.
                </p>
              </div>

              <form onSubmit={handleCreateShopItem} className="flex flex-wrap gap-2">
                <input
                  type="text"
                  placeholder="Item name (e.g. Debt Eraser)"
                  value={itemName}
                  onChange={(e) => setItemName(e.target.value)}
                  className="border p-1.5 rounded text-xs text-black bg-white flex-1 min-w-40"
                  required
                />
                <input
                  type="text"
                  placeholder="Description (optional)"
                  value={itemDesc}
                  onChange={(e) => setItemDesc(e.target.value)}
                  className="border p-1.5 rounded text-xs text-black bg-white flex-1 min-w-40"
                />
                <input
                  type="number"
                  step="0.01"
                  placeholder="Price ($)"
                  value={itemPrice}
                  onChange={(e) => setItemPrice(e.target.value)}
                  className="border p-1.5 rounded text-xs text-black bg-white w-24"
                  required
                />
                <input
                  type="number"
                  min="0"
                  placeholder="Stock (blank = ∞)"
                  value={itemStock}
                  onChange={(e) => setItemStock(e.target.value)}
                  className="border p-1.5 rounded text-xs text-black bg-white w-32"
                />
                <select
                  value={itemPerkType}
                  onChange={(e) =>
                    setItemPerkType(
                      e.target.value as "none" | "debt_relief" | "cash_bonus"
                    )
                  }
                  className="border p-1.5 rounded text-xs text-black bg-white"
                >
                  <option value="none">No Auto Perk</option>
                  <option value="debt_relief">Perk: Debt Relief ($)</option>
                  <option value="cash_bonus">Perk: Cash Bonus ($)</option>
                </select>
                {itemPerkType !== "none" && (
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="Perk $"
                    value={itemPerkValue}
                    onChange={(e) => setItemPerkValue(e.target.value)}
                    className="border p-1.5 rounded text-xs text-black bg-white w-24"
                    required
                  />
                )}
                <button
                  type="submit"
                  className="bg-amber-500 text-black font-bold text-xs px-3 py-1.5 rounded"
                >
                  + Add Item
                </button>
              </form>
            </section>
          )}
        </>
      )}

      {/* ==================== LEADERBOARD TAB ==================== */}
      {activeTab === "leaderboard" && (
        <section className="border rounded-lg p-5 space-y-4">
          <div>
            <h2 className="font-bold text-lg">Net Worth Leaderboard</h2>
            <p className="text-xs opacity-75">
              Ranked by Cash + Savings + Crypto Holdings − Loan Debt.
            </p>
          </div>

          <div className="space-y-2">
            {rankedUsers.map((u, idx) => {
              const uPort = calcPortfolioValue(u);
              const uNet = calcNetWorth(u);
              const isMe = u.uid === profile?.uid;

              return (
                <div
                  key={u.uid}
                  className={`border rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-2 ${
                    isMe ? "border-blue-400/60 bg-blue-950/20" : "bg-white/5"
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <span className="text-sm font-extrabold w-7 text-amber-300">
                      #{idx + 1}
                    </span>
                    <div>
                      <p className="text-sm font-semibold">
                        {u.email}{" "}
                        {isMe && (
                          <span className="text-[11px] bg-blue-600 text-white px-1.5 py-0.5 rounded ml-1">
                            You
                          </span>
                        )}
                        {u.isAdmin && (
                          <span className="text-xs text-amber-400 ml-1">(CEO)</span>
                        )}
                      </p>
                      <p className="text-xs opacity-70">
                        Cash: {fmtMoney(u.balance)} • Savings: {fmtMoney(u.savingsBalance)} •
                        Crypto: {fmtMoney(uPort)} • Debt: {fmtMoney(u.loanDebt)}
                      </p>
                    </div>
                  </div>
                  <p className="text-base font-bold text-emerald-400">{fmtMoney(uNet)}</p>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* ==================== ACTIVITY TAB ==================== */}
      {activeTab === "activity" && (
        <section className="border rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-bold text-sm">Live Activity Feed</h2>
            <div className="flex flex-wrap gap-1">
              {(["all", "bank", "crypto", "shop", "chores"] as FeedFilter[]).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFeedFilter(f)}
                  className={`text-[11px] px-2 py-0.5 rounded capitalize border ${
                    feedFilter === f
                      ? "bg-white text-black font-bold"
                      : "border-white/15 opacity-75 hover:opacity-100"
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>

          {visibleTxLogs.length === 0 ? (
            <p className="text-xs opacity-60">No activity in this filter.</p>
          ) : (
            <ul className="space-y-1 text-xs opacity-85">
              {visibleTxLogs.map((tx) => (
                <li key={tx.id} className="border-b border-white/10 pb-1">
                  {tx.text}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </main>
  );
}