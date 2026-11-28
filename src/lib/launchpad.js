import {
  AmmoraV4LaunchCurveClient,
  giwaSepoliaAutoRoute,
  giwaSepoliaAutoRouteDeployment,
} from '@ammora-protocol/sdk';
import {
  erc20Abi,
  isAddress,
  parseAbiItem,
  parseUnits,
  formatUnits,
  zeroAddress,
} from 'viem';
import { getPublicClient, CHAIN_ID, ammoraChain } from './ammora.js';
import { createConnectedWalletClient, getInjectedProvider } from './wallet.js';

const launch = giwaSepoliaAutoRouteDeployment.contracts.launch;
const core = {
  launchFactory: launch.factory,
  feePolicy: launch.feePolicy,
};
const LAUNCH_CREATED = parseAbiItem(
  'event LaunchCreated(address indexed token, address indexed curve, address indexed creator, uint256 configId, bytes32 configHash, uint16 protocolVersion, string metadataURI)',
);

function assertAddress(value, label) {
  if (!isAddress(value)) throw new Error(label + ' must be a valid EVM address.');
  return value;
}

function curveClient(client, curve) {
  return new AmmoraV4LaunchCurveClient(client, assertAddress(curve, 'Curve address'), core);
}

export async function discoverRecentLaunches({ spanBlocks = 100_000n, chunkSize = 10_000n } = {}) {
  const client = getPublicClient();
  const head = await client.getBlockNumber();
  const from = head > spanBlocks ? head - spanBlocks : 0n;
  const items = [];
  const warnings = [];

  for (let start = from; start <= head; start += chunkSize) {
    const end = start + chunkSize - 1n > head ? head : start + chunkSize - 1n;
    try {
      const logs = await client.getLogs({
        address: launch.factory,
        event: LAUNCH_CREATED,
        fromBlock: start,
        toBlock: end,
      });
      for (const log of logs) {
        const { token, curve, creator, configId, metadataURI } = log.args;
        if (!token || !curve || !creator || log.blockNumber === null || !log.transactionHash) continue;
        items.push({
          token, curve, creator, configId: configId ?? 0n,
          blockNumber: log.blockNumber,
          transactionHash: log.transactionHash,
          metadataURI: metadataURI ?? '',
        });
      }
    } catch (error) {
      warnings.push('Block range ' + start + '–' + end + ' could not be scanned: ' + (error?.shortMessage || error?.message || 'RPC error'));
    }
  }

  const unique = [...new Map(items.map((item) => [item.curve.toLowerCase(), item])).values()]
    .sort((a, b) => a.blockNumber > b.blockNumber ? -1 : a.blockNumber < b.blockNumber ? 1 : 0)
    .slice(0, 30);

  await Promise.all(unique.map(async (item) => {
    try {
      const [name, symbol, decimals] = await Promise.all([
        client.readContract({ address: item.token, abi: erc20Abi, functionName: 'name' }),
        client.readContract({ address: item.token, abi: erc20Abi, functionName: 'symbol' }),
        client.readContract({ address: item.token, abi: erc20Abi, functionName: 'decimals' }),
      ]);
      item.name = name;
      item.symbol = symbol;
      item.decimals = decimals;
    } catch {
      item.name = 'Token';
      item.symbol = 'UNKNOWN';
      item.decimals = 18;
    }
  }));

  return { items: unique, head: String(head), warnings };
}

export async function inspectCurve(curveAddress) {
  const client = getPublicClient();
  const curve = curveClient(client, curveAddress);
  const blockNumber = await client.getBlockNumber();
  const [state, progress] = await Promise.all([
    curve.getStateAtBlock(blockNumber),
    curve.getMigrationProgressAtBlock(blockNumber),
  ]);

  const factoryToken = await client.readContract({
    address: launch.factory,
    abi: [{
      type: 'function', name: 'tokenForCurve', stateMutability: 'view',
      inputs: [{ name: 'curve', type: 'address' }], outputs: [{ type: 'address' }],
    }],
    functionName: 'tokenForCurve',
    args: [curveAddress],
    blockNumber,
  });
  if (factoryToken === zeroAddress || factoryToken.toLowerCase() !== state.baseToken.toLowerCase()) {
    throw new Error('This address is not a curve created by the selected Ammora V4 Launch Factory.');
  }
  if (state.feePolicy.toLowerCase() !== launch.feePolicy.toLowerCase()) {
    throw new Error('The curve is bound to a different fee policy than the selected SDK deployment.');
  }

  const [baseSymbol, baseDecimals, quoteSymbol, quoteDecimals] = await Promise.all([
    client.readContract({ address: state.baseToken, abi: erc20Abi, functionName: 'symbol', blockNumber }),
    client.readContract({ address: state.baseToken, abi: erc20Abi, functionName: 'decimals', blockNumber }),
    client.readContract({ address: state.quoteToken, abi: erc20Abi, functionName: 'symbol', blockNumber }),
    client.readContract({ address: state.quoteToken, abi: erc20Abi, functionName: 'decimals', blockNumber }),
  ]);

  return {
    curveAddress,
    state,
    progress,
    blockNumber: String(blockNumber),
    baseSymbol,
    baseDecimals,
    quoteSymbol,
    quoteDecimals,
  };
}

export async function quoteCurveInput(snapshot, side, amountText) {
  const amount = String(amountText ?? '').trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(amount) || Number(amount) <= 0) {
    throw new Error('Enter a positive token amount.');
  }
  if (Number(snapshot.state.status) !== 1) {
    throw new Error('Only an Active (status 1) curve can be quoted for ordinary trading.');
  }
  const isSell = side === 'sell';
  const inputDecimals = isSell ? snapshot.baseDecimals : snapshot.quoteDecimals;
  const amountIn = parseUnits(amount, inputDecimals);
  if (amountIn <= 0n) throw new Error('The amount is below the smallest supported token unit.');

  const client = getPublicClient();
  const curve = curveClient(client, snapshot.curveAddress);
  const quote = await curve.quoteExactInputAtBlock(amountIn, isSell, BigInt(snapshot.blockNumber));
  if (quote.amountLeft !== 0n || quote.amountIn !== amountIn || quote.amountOut <= 0n) {
    throw new Error('The quote is partial, dust or otherwise non-executable. Reduce the amount and request a fresh quote.');
  }
  return {
    amountIn,
    amountOut: quote.amountOut,
    fee: quote.fee,
    inputSymbol: isSell ? snapshot.baseSymbol : snapshot.quoteSymbol,
    outputSymbol: isSell ? snapshot.quoteSymbol : snapshot.baseSymbol,
    inputDecimals,
    outputDecimals: isSell ? snapshot.quoteDecimals : snapshot.baseDecimals,
    blockNumber: snapshot.blockNumber,
  };
}

async function assertLiveWallet(account) {
  const provider = getInjectedProvider();
  if (!provider) throw new Error('Wallet provider unavailable. Reconnect before signing.');
  const [chainHex, accounts] = await Promise.all([
    provider.request({ method: 'eth_chainId' }),
    provider.request({ method: 'eth_accounts' }),
  ]);
  if (Number.parseInt(chainHex, 16) !== CHAIN_ID) throw new Error('Switch the wallet to GIWA Sepolia (91342) before signing.');
  if (!Array.isArray(accounts) || !accounts.some((item) => item.toLowerCase() === account.toLowerCase())) {
    throw new Error('The active wallet account changed. Reconnect and review the transaction again.');
  }
}

export async function executeCurveSwap(snapshot, side, amountText, account) {
  assertAddress(account, 'Wallet address');
  await assertLiveWallet(account);
  const client = getPublicClient();
  const curve = curveClient(client, snapshot.curveAddress);
  const blockNumber = await client.getBlockNumber();
  const state = await curve.getStateAtBlock(blockNumber);
  if (Number(state.status) !== 1) throw new Error('The curve is no longer Active. Refresh its state before trading.');

  const isSell = side === 'sell';
  const inputDecimals = isSell ? snapshot.baseDecimals : snapshot.quoteDecimals;
  const amountIn = parseUnits(String(amountText).trim(), inputDecimals);
  if (amountIn <= 0n) throw new Error('Trade amount must be positive.');

  const plan = await curve.planSwapExactInput({
    includedAmountIn: amountIn,
    baseForQuote: isSell,
    allowPartialFill: false,
    slippageBps: 100,
    recipient: account,
    deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
  });
  if (plan.quote.amountLeft !== 0n || plan.quote.amountIn !== amountIn || plan.quote.amountOut <= 0n) {
    throw new Error('The fresh SDK quote is not a full executable fill. No swap was submitted.');
  }

  const walletClient = createConnectedWalletClient();
  const approval = plan.approvalRequirement;
  if (approval) {
    const allowance = await client.readContract({
      address: approval.token,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [account, approval.spender],
    });
    if (allowance < approval.amount) {
      await assertLiveWallet(account);
      const approvalHash = await walletClient.writeContract({
        address: approval.token,
        abi: erc20Abi,
        functionName: 'approve',
        args: [approval.spender, approval.amount],
        account,
        chain: ammoraChain,
      });
      const approvalReceipt = await client.waitForTransactionReceipt({ hash: approvalHash });
      if (approvalReceipt.status !== 'success') throw new Error('Token approval reverted. The swap was not submitted.');
    }
  }

  await assertLiveWallet(account);
  await client.call({
    account,
    to: plan.transaction.to,
    data: plan.transaction.data,
  });
  const hash = await walletClient.sendTransaction({
    account,
    to: plan.transaction.to,
    data: plan.transaction.data,
    value: plan.transaction.value ?? 0n,
    chain: ammoraChain,
  });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') {
    return { status: 'reverted', hash, blockNumber: String(receipt.blockNumber) };
  }
  return {
    status: 'confirmed',
    hash,
    blockNumber: String(receipt.blockNumber),
    expectedAmountOut: plan.quote.amountOut.toString(),
    amountIn: amountIn.toString(),
    fee: plan.quote.fee.toString(),
  };
}

export async function executeCurveMigration(snapshot, account) {
  assertAddress(account, 'Wallet address');
  await assertLiveWallet(account);
  const client = getPublicClient();
  const curve = curveClient(client, snapshot.curveAddress);
  const blockNumber = await client.getBlockNumber();
  const state = await curve.getStateAtBlock(blockNumber);

  if (Number(state.status) === 3 && state.canonicalPool !== zeroAddress) {
    return { status: 'already_migrated', canonicalPool: state.canonicalPool };
  }
  if (Number(state.status) !== 2) {
    throw new Error('Migration is available only when the curve reports ReadyToMigrate (status 2). The app will not force a final fill.');
  }

  const plan = await curve.planMigrateAtBlock(blockNumber);
  await client.call({
    account,
    to: plan.transaction.to,
    data: plan.transaction.data,
    blockNumber,
  });
  await assertLiveWallet(account);
  const walletClient = createConnectedWalletClient();
  const hash = await walletClient.sendTransaction({
    account,
    to: plan.transaction.to,
    data: plan.transaction.data,
    chain: ammoraChain,
  });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') {
    return { status: 'reverted', hash, blockNumber: String(receipt.blockNumber) };
  }

  const confirmedBlock = await client.getBlockNumber();
  const after = await curve.getStateAtBlock(confirmedBlock);
  if (Number(after.status) !== 3 || after.canonicalPool === zeroAddress) {
    return {
      status: 'confirmed_unreconciled',
      hash,
      blockNumber: String(receipt.blockNumber),
      message: 'Migration receipt succeeded, but the confirmed curve snapshot does not yet expose a canonical pool. Keep this hash and reconcile; do not submit migration again.',
    };
  }
  return {
    status: 'confirmed',
    hash,
    blockNumber: String(receipt.blockNumber),
    canonicalPool: after.canonicalPool,
    asOfBlock: String(confirmedBlock),
  };
}

export function formatCurveAmount(raw, decimals, maximumFractionDigits = 6) {
  const formatted = formatUnits(BigInt(raw), decimals);
  const [whole, fraction = ''] = formatted.split('.');
  return fraction ? whole + '.' + fraction.slice(0, maximumFractionDigits).replace(/0+$/, '') : whole;
}
