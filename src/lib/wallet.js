import { createWalletClient, custom } from 'viem';
import { ammoraChain, deployment } from './ammora.js';

let activeProvider = null;
let userDisconnected = false;
let walletConnectProvider = null;
let walletConnectProviderPromise = null;
const walletConnectProjectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID?.trim();
const rpcUrl = ammoraChain.rpcUrls.default.http[0];
const fallbackAppUrl = 'https://blueprint-ammora.vercel.app';

async function getWalletConnectProvider() {
  if (!walletConnectProjectId) {
    throw new Error('Mobile wallet connection is not configured yet. Add VITE_WALLETCONNECT_PROJECT_ID from Reown Cloud to enable WalletConnect on iOS Safari and Android browsers.');
  }
  if (!walletConnectProviderPromise) {
    walletConnectProviderPromise = (async () => {
      const { EthereumProvider } = await import('@walletconnect/ethereum-provider');
      const appUrl = typeof window !== 'undefined' ? window.location.origin : fallbackAppUrl;
      const provider = await EthereumProvider.init({
        projectId: walletConnectProjectId,
        optionalChains: [deployment.chain.id],
        showQrModal: true,
        rpcMap: { [deployment.chain.id]: rpcUrl },
        // Only request what the app uses. Blind-signing methods such as eth_sign are never needed.
        methods: ['eth_sendTransaction'],
        events: ['chainChanged', 'accountsChanged'],
        metadata: {
          name: 'BLUEPRINT',
          description: 'Independent Ammora V4 launch workspace for GIWA Sepolia',
          url: appUrl,
          icons: [appUrl + '/favicon.svg'],
        },
      });
      walletConnectProvider = provider;
      return provider;
    })().catch((error) => {
      walletConnectProviderPromise = null;
      throw error;
    });
  }
  return walletConnectProviderPromise;
}

/** The EIP-1193 provider the app should use: the connected WalletConnect session, else an injected wallet. */
export function getInjectedProvider() {
  if (typeof window === 'undefined') return null;
  return activeProvider || window.ethereum || null;
}

export async function readWalletSnapshot() {
  if (userDisconnected) return { address: null, chainId: null };
  let provider = getInjectedProvider();
  if (!provider && walletConnectProjectId) {
    provider = await getWalletConnectProvider();
  }
  if (!provider) return { address: null, chainId: null };
  if (provider === walletConnectProvider) {
    // A WalletConnect provider without a session cannot answer account requests yet.
    if (!provider.session) return { address: null, chainId: null };
    activeProvider = provider;
  }
  const [accounts, chainHex] = await Promise.all([
    provider.request({ method: 'eth_accounts' }),
    provider.request({ method: 'eth_chainId' }),
  ]);
  return {
    address: Array.isArray(accounts) && accounts[0] ? accounts[0] : null,
    chainId: Number.parseInt(chainHex, 16),
  };
}

export async function connectWallet() {
  userDisconnected = false;
  let provider = getInjectedProvider();
  if (!provider) provider = await getWalletConnectProvider();
  if (typeof provider.connect === 'function' && !provider.session) {
    await provider.connect();
  }
  activeProvider = provider;
  const accounts = await provider.request({ method: 'eth_requestAccounts' });
  const snapshot = await readWalletSnapshot();
  if (!Array.isArray(accounts) || !accounts[0] || !snapshot.address) {
    throw new Error('The wallet did not return an account. Approve the connection and try again.');
  }
  return snapshot;
}

export async function disconnectWallet() {
  userDisconnected = true;
  const provider = activeProvider;
  activeProvider = null;
  if (provider && typeof provider.disconnect === 'function' && provider.session) {
    await provider.disconnect();
  }
}

export function createConnectedWalletClient(account) {
  const provider = getInjectedProvider();
  if (!provider) throw new Error('Wallet provider is unavailable. Reconnect your wallet.');
  return createWalletClient({ ...(account ? { account } : {}), chain: ammoraChain, transport: custom(provider) });
}

export async function switchToGiwaSepolia() {
  const provider = getInjectedProvider();
  if (!provider) throw new Error('No EIP-1193 wallet is connected.');
  const chainIdHex = '0x' + deployment.chain.id.toString(16);
  try {
    await provider.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: chainIdHex }],
    });
  } catch (error) {
    if (error?.code !== 4902) throw error;
    if (!rpcUrl) throw new Error('The selected SDK deployment does not publish an RPC URL for wallet setup.');
    const explorerBase = deployment.chain.blockExplorers?.default?.url || deployment.chain.explorers?.default?.url;
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [{
        chainId: chainIdHex,
        chainName: deployment.chain.name,
        nativeCurrency: deployment.chain.nativeCurrency,
        rpcUrls: [rpcUrl],
        ...(explorerBase ? { blockExplorerUrls: [explorerBase] } : {}),
      }],
    });
  }
  return readWalletSnapshot();
}

export function shortAddress(address) {
  return typeof address === 'string' && address.length > 10
    ? address.slice(0, 6) + '…' + address.slice(-4)
    : (address || 'Not connected');
}
