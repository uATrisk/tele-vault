import { useState, useEffect, useCallback } from "react";
import { api } from "../api";

export interface RepairState {
  needsRepair: boolean;
  chunklessItemIds: string[];
  totalItems: number;
  isLoading: boolean;
  error: string | null;
  checkRepair: () => Promise<void>;
}

export function useRepair(): RepairState {
  const [needsRepair, setNeedsRepair] = useState(false);
  const [chunklessItemIds, setChunklessItemIds] = useState<string[]>([]);
  const [totalItems, setTotalItems] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checkRepair = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.getRepairStatus();
      setNeedsRepair(res.needsRepair);
      setChunklessItemIds(res.chunklessItemIds || []);
      setTotalItems(res.totalItems || 0);
    } catch (err: any) {
      setError(err?.message || "Failed to check repair status");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    checkRepair();
  }, [checkRepair]);

  return {
    needsRepair,
    chunklessItemIds,
    totalItems,
    isLoading,
    error,
    checkRepair,
  };
}
