/** Pure market accounts, trade/craft, and supply-demand quotes for Mauri. */

export type MarketItems = Record<string, number>;

export type MarketAccount = {
  coins: number;
  items: MarketItems;
};

export type MarketAccounts = Record<string, MarketAccount>;

export type MarketSnapshot = {
  accounts: MarketAccounts;
};

export type TradeReceipt = {
  buyer: string;
  seller: string;
  item: string;
  quantity: number;
  unitPrice: number;
  total: number;
};

export type CraftReceipt = {
  owner: string;
  inputs: MarketItems;
  outputs: MarketItems;
};

export type Market = {
  trade(
    buyer: string,
    seller: string,
    item: string,
    quantity: number,
    unitPrice: number,
  ): TradeReceipt;
  craft(
    owner: string,
    inputs: MarketItems,
    outputs: MarketItems,
  ): CraftReceipt;
  snapshot(): MarketSnapshot;
  restore(snapshot: MarketSnapshot): void;
};

export function quote(basePrice: number, stock: number, demand: number): number;

export function createMarket(accounts: MarketAccounts): Market;

export default createMarket;
