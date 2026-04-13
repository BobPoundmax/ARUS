export type MockPosition = {
  id: string;
  chainId: number;
  label: string;
  pair: string;
  status: "active" | "closed";
};

export const MOCK_POSITIONS: MockPosition[] = [
  {
    id: "1",
    chainId: 8453,
    label: "Demo",
    pair: "WETH/USDC",
    status: "active",
  },
];
