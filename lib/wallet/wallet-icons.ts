/**
 * Wallet logos for the picker, served from our own origin.
 *
 * The wallet kit points at third-party hosts, which the CSP (`img-src 'self'
 * data:`) blocks. `/api/claim/wallet-icons/<id>` fetches them server-side, so
 * the CSP stays closed and wallet users' IPs are not sent to those hosts.
 * Keys are the kit's `productId`s. Wallets not listed here (their logos are
 * inline `data:` images) keep the kit's own icon.
 */
const KIT = "https://stellar.creit.tech/wallet-icons";

export const WALLET_ICONS: ReadonlyMap<string, string> = new Map([
  ["albedo", `${KIT}/albedo.png`],
  ["BitgetWallet", `${KIT}/bitget.png`],
  ["cactuslink", `${KIT}/cactuslink.png`],
  ["fordefi", `${KIT}/fordefi.png`],
  ["freighter", `${KIT}/freighter.png`],
  ["hana", `${KIT}/hana.png`],
  ["klever", `${KIT}/klever.png`],
  ["lobstr", `${KIT}/lobstr.png`],
  ["onekey", "https://uni.onekey-asset.com/static/logo/onekey.png"],
  ["rabet", `${KIT}/rabet.png`],
  ["scopuly", "https://scopuly.com/img/logo/icon.png"],
  ["varial", `${KIT}/varial.png`],
  ["xbull", `${KIT}/xbull.png`],
]);

/** Point each wallet module's logo at our own route. */
export function withLocalIcons<T extends { productId: string; productIcon: string }>(modules: T[]): T[] {
  for (const m of modules) {
    if (WALLET_ICONS.has(m.productId)) m.productIcon = `/api/claim/wallet-icons/${m.productId}`;
  }
  return modules;
}
