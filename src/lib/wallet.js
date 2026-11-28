import { createWalletClient, custom } from 'viem';
import { ammoraChain, deployment } from './ammora.js';

let activeProvider = null;
let userDisconnected = false;
let walletConnectProviderPromise = null;
const walletConnectProjectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID?.trim();
const rpcUrl = ammoraChain.rpcUrls.default.http[0];

async function getWalletConnectProvider() {
  if (!walletConnectProjectId) {
    throw new Error('Mobile wallet connection is not configured yet. Add VITE_WALLETCONNECT_PROJECT_ID from Reown Cloud to enable WalletConnect on iOS Safari and Android browsers.');
  }
  if (!walletConnectProviderPromise) {
    walletConnectProviderPromise = (async () => {
      const { EthereumProvider } = await import('@walletconnect/ethereum-provider');
      const provider = await EthereumProvider.init({
        projectId: walletConnectProjectId,
        optionalChains: [deployment.chain.id],
        showQrModal: true,
        rpcMap: { [deployment.chain.id]: rpcUrl },
        methods: ['eth_sendTransaction', 'personal_sign', 'eth_sign', 'eth_signTypedData', 'eth_signTypedData_v4'],
        events: ['chainChanged', 'accountsChanged'],
        metadata: {
          name: 'AMMORA BLUEPRINT',
          description: 'Independent Ammora V4 launch workspace',
          url: typeof window !== 'undefined' ? window.location.origin : 'https://ammora-blueprint.vercel.app',
          icons: [typeof window !== 'undefined' ? window.location.origin + '/favicon.svg' : 'https://ammora-blueprint.vercel.app/favicon.svg'],
        },
      });
      return provider;
    })().catch((error) => {
      walletConnectProviderPromise = null;
      throw error;
    });
  }
  activeProvider = await walletConnectProviderPromise;
  return activeProvider;
}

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
  activeProvider = provider;
  if (typeof provider.connect === 'function' && !provider.session) {
    await provider.connect();
  }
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
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [{
        chainId: chainIdHex,
        chainName: deployment.chain.name,
        nativeCurrency: deployment.chain.nativeCurrency,
        rpcUrls: [rpcUrl],
      }],
    });
  }
  return readWalletSnapshot();
}

export function shortAddress(address) {
  return address ? address.slice(0, 6) + '…' + address.slice(-4) : 'Not connected';
}
