"use client";

import { useEffect, useMemo, useState } from "react";
import type { OrderDTO } from "@/lib/types";
import { api } from "./api-client";

/**
 * The loaded orders plus, while something is typed, older matches fetched from the server. The app
 * only keeps the latest finished orders in memory, so a search over those alone misses old bills.
 */
export function useOrderSearch(loaded: OrderDTO[], query: string): { orders: OrderDTO[]; searching: boolean; failed: boolean } {
  const text = query.trim();
  const [found, setFound] = useState<{ text: string; orders: OrderDTO[]; failed?: boolean }>({ text: "", orders: [] });

  useEffect(() => {
    if (text.length < 2) return;
    let stale = false;
    const timer = setTimeout(() => {
      api.findOrders(text)
        .then((orders) => { if (!stale) setFound({ text, orders }); })
        // Said out loud: "no bill matches" would be wrong when older bills could not be checked.
        .catch(() => { if (!stale) setFound({ text, orders: [], failed: true }); });
    }, 300);
    return () => { stale = true; clearTimeout(timer); };
    // `loaded` changes after every save, which refreshes older orders on screen too.
  }, [text, loaded]);

  const orders = useMemo(() => {
    if (text.length < 2 || found.text !== text) return loaded;
    const have = new Set(loaded.map((o) => o.id));
    return [...loaded, ...found.orders.filter((o) => !have.has(o.id))];
  }, [loaded, found, text]);

  return { orders, searching: text.length >= 2 && found.text !== text, failed: text.length >= 2 && found.text === text && !!found.failed };
}
