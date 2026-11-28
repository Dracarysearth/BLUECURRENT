import {
  AMMORA_FEE_POLICY_VERSION,
  AmmoraV4MigrationMode,
  AmmoraV4LaunchCurveClient,
  assertAmmoraV4Config,
  buildCreateAmmoraV4Config,
  buildSingleSegmentCurve,
  concentratedDepositQuote,
  getAmmoraV4ConfigAtBlock,
  parseAmmoraV4ConfigCreatedReceipt,
  ammoraLaunchFactoryV4Abi,
  ammoraLaunchPoolV4Abi,
  classifyAmmoraV4ExactInputFill,
  giwaSepoliaAutoRoute,
  giwaSepoliaAutoRouteDeployment,
  parseAmmoraV4MigratedReceipt,
  parseAmmoraV4SwapReceipt,
  resolveAmmoraFinalizedHead,
  verifyAmmoraV4CoreAtBlock,
} from '@ammora-protocol/sdk';
import {
  encodeFunctionData,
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


const BLOCKED_CONFIG_HASH = '0x6048908774397e0691bb0e19f72dabb790eb0d892d6081d3622b39e7f738e667';
const SUPPORTED_QUOTE_TOKEN = '0x4200000000000000000000000000000000000006';

function deriveConfigFromTemplate(template, saleSupply, migrationQuoteThreshold) {
  if (saleSupply <= 0n || migrationQuoteThreshold <= 0n) {
    throw new RangeError('Sale supply and quote threshold must be positive.');
  }
  if (template.config.migrationMode !== AmmoraV4MigrationMode.Concentrated) {
    throw new RangeError('This builder currently supports the documented concentrated graduation model only.');
  }
  const curve = buildSingleSegmentCurve(
    template.config.startSqrtPrice,
    saleSupply,
    migrationQuoteThreshold,
  );
  const segment = curve[0];
  if (!segment) throw new Error('SDK curve builder returned no segment.');
  const range = {
    sqrtPriceX64: segment.upperSqrtPrice,
    sqrtMinPriceX64: segment.lowerSqrtPrice,
    sqrtMaxPriceX64: segment.upperSqrtPrice * 2n,
  };
  const migrationQuoteFeeRaw = migrationQuoteThreshold * BigInt(template.config.migrationQuoteFeeBps) / 10_000n;
  const quoteAfterFee = migrationQuoteThreshold - migrationQuoteFeeRaw;
  const destination = concentratedDepositQuote(range, { quoteAmount: quoteAfterFee });
  const vesting = template.config.lockedBaseVesting;
  const lockedBaseRaw = vesting.cliffUnlockAmount + vesting.amountPerPeriod * BigInt(vesting.numberOfPeriods);
  const config = {
    ...template.config,
    totalSupply: saleSupply + destination.baseAmount + lockedBaseRaw,
    migrationQuoteThreshold,
    migrationBaseThreshold: destination.baseAmount,
    postMigrationSqrtMinPrice: range.sqrtMinPriceX64,
    postMigrationSqrtMaxPrice: range.sqrtMaxPriceX64,
    postMigrationLiquidity: destination.liquidity,
  };
  assertAmmoraV4Config(config, curve);
  return {
    config,
    curve,
    economics: {
      saleAllocationRaw: saleSupply,
      grossMigrationBaseRaw: destination.baseAmount,
      grossMigrationQuoteRaw: destination.quoteAmount,
      migrationQuoteFeeRaw,
      quoteSurplusToProtocolRaw: quoteAfterFee - destination.quoteAmount,
      lockedBaseRaw,
      totalSupplyRaw: config.totalSupply,
    },
  };
}

async function readConfigTemplate(templateId) {
  const client = getPublicClient();
  const blockNumber = await resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality);
  const core = {
    configRegistry: launch.configRegistry,
    launchFactory: launch.factory,
    graduationAdapter: launch.graduationAdapter,
    feePolicy: launch.feePolicy,
  };
  await verifyAmmoraV4CoreAtBlock(client, core, blockNumber);
  const template = await getAmmoraV4ConfigAtBlock(client, launch.configRegistry, BigInt(templateId), blockNumber);
  if (!template?.config || !template.enabled) throw new Error('The selected template Config is missing or disabled.');
  if (BigInt(templateId) === 6n || String(template.configHash).toLowerCase() === BLOCKED_CONFIG_HASH) {
    throw new Error('The affected GIWA Config #6/hash is blocked for new Config derivation.');
  }
  if (template.config.quoteToken.toLowerCase() !== SUPPORTED_QUOTE_TOKEN) {
    throw new Error('This release only derives WETH-quoted Configs. The selected template uses another quote asset.');
  }
  if (template.config.migrationMode !== AmmoraV4MigrationMode.Concentrated) {
    throw new Error('Only the concentrated graduation template is supported by this Config Builder.');
  }
  return { client, blockNumber, template };
}

export async function previewNewConfig({ templateId, saleSupplyText, quoteThresholdText, owner }) {
  assertAddress(owner, 'Config owner');
  if (!/^[1-9]\\d*$/.test(String(templateId))) throw new Error('Enter a positive template Config ID.');
  const { client, blockNumber, template } = await readConfigTemplate(templateId);
  const quoteDecimals = await client.readContract({
    address: template.config.quoteToken, abi: erc20Abi, functionName: 'decimals', blockNumber,
  });
  const saleSupply = parseUnits(String(saleSupplyText).trim(), template.config.tokenDecimals);
  const quoteThreshold = parseUnits(String(quoteThresholdText).trim(), quoteDecimals);
  const derived = deriveConfigFromTemplate(template, saleSupply, quoteThreshold);
  const transaction = {
    to: launch.configRegistry,
    ...buildCreateAmmoraV4Config(derived.config, derived.curve, owner),
  };
  await client.call({ account: owner, ...transaction, blockNumber });
  return {
    owner,
    templateId: String(templateId),
    templateHash: template.configHash,
    blockNumber: String(blockNumber),
    quoteDecimals,
    tokenDecimals: template.config.tokenDecimals,
    quoteSymbol: await client.readContract({
      address: template.config.quoteToken, abi: erc20Abi, functionName: 'symbol', blockNumber,
    }),
    saleSupplyText,
    quoteThresholdText,
    ...derived,
    transaction,
  };
}

export async function createNewConfig(preview, account) {
  assertAddress(account, 'Config owner');
  if (account.toLowerCase() !== preview.owner.toLowerCase()) {
    throw new Error('The connected wallet must be the reviewed Config owner. Config ownership is immutable.');
  }
  await assertLiveWallet(account);
  const { client, blockNumber, template } = await readConfigTemplate(preview.templateId);
  if (String(template.configHash).toLowerCase() !== String(preview.templateHash).toLowerCase()) {
    throw new Error('The template Config changed after preview. Review and build a new Config.');
  }
  const derived = deriveConfigFromTemplate(
    template,
    parseUnits(String(preview.saleSupplyText).trim(), preview.tokenDecimals),
    parseUnits(String(preview.quoteThresholdText).trim(), preview.quoteDecimals),
  );
  const transaction = {
    to: launch.configRegistry,
    ...buildCreateAmmoraV4Config(derived.config, derived.curve, account),
  };
  if (transaction.data !== preview.transaction.data) {
    throw new Error('The derived Config calldata differs from the reviewed preview. No transaction was submitted.');
  }
  await client.call({ account, ...transaction, blockNumber });
  await assertLiveWallet(account);
  const walletClient = createConnectedWalletClient();
  const hash = await walletClient.sendTransaction({ account, ...transaction, chain: ammoraChain });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') return { status: 'reverted', hash, blockNumber: String(receipt.blockNumber) };
  const created = parseAmmoraV4ConfigCreatedReceipt(receipt, launch.configRegistry);
  const confirmed = await getAmmoraV4ConfigAtBlock(client, launch.configRegistry, created.configId, receipt.blockNumber);
  const rebuilt = buildCreateAmmoraV4Config(confirmed.config, confirmed.segments, account);
  if (confirmed.configHash.toLowerCase() !== created.configHash.toLowerCase()
    || confirmed.identity.owner.toLowerCase() !== account.toLowerCase()
    || confirmed.identity.feeClaimer.toLowerCase() !== created.feeClaimer.toLowerCase()
    || rebuilt.data !== transaction.data) {
    throw new Error('Config creation receipt and registry storage do not match the reviewed Config. Keep the transaction hash; do not retry.');
  }
  return { status: 'confirmed', hash, blockNumber: String(receipt.blockNumber), ...created };
}

export async function discoverRecentLaunches({ spanBlocks = 100_000n, chunkSize = 10_000n } = {}) {
  const client = getPublicClient();
  const head = await resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality);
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
  const blockNumber = await resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality);
  const launchCore = {
    configRegistry: launch.configRegistry,
    launchFactory: launch.factory,
    graduationAdapter: launch.graduationAdapter,
    feePolicy: launch.feePolicy,
  };
  await verifyAmmoraV4CoreAtBlock(client, launchCore, blockNumber);
  const [state, progress] = await Promise.all([
    curve.getStateAtBlock(blockNumber),
    curve.getMigrationProgressAtBlock(blockNumber),
  ]);

  const factoryToken = await client.readContract({
    address: launch.factory,
    abi: ammoraLaunchFactoryV4Abi,
    functionName: 'tokenForCurve',
    args: [curveAddress],
    blockNumber,
  });
  if (factoryToken === zeroAddress || factoryToken.toLowerCase() !== state.baseToken.toLowerCase()) {
    throw new Error('This address is not a curve created by the selected Ammora V4 Launch Factory.');
  }
  if (state.feePolicy.toLowerCase() !== launch.feePolicy.toLowerCase() || state.feePolicyVersion !== AMMORA_FEE_POLICY_VERSION) {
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

function buildExplicitCurvePlan(client, curveAddress, state, blockNumber, amountIn, side, recipient) {
  const isSell = side === 'sell';
  const baseForQuote = isSell;
  const tokenIn = isSell ? state.baseToken : state.quoteToken;
  const sdk = curveClient(client, curveAddress);
  return (async () => {
    const quote = await sdk.quoteExactInputAtBlock(amountIn, baseForQuote, blockNumber);
    const fill = classifyAmmoraV4ExactInputFill(quote, baseForQuote);
    if (fill.kind !== 'full') {
      throw new Error('Ordinary trades must fill completely. SDK classified this order as ' + fill.kind + '; reduce the amount and quote again.');
    }
    const minimumAmountOut = quote.amountOut * 9900n / 10000n;
    if (minimumAmountOut <= 0n) throw new Error('Minimum output rounds to zero; increase the order size or do not trade.');
    return {
      quote: { ...quote, minimumAmountOut },
      transaction: {
        to: curveAddress,
        data: encodeFunctionData({
          abi: ammoraLaunchPoolV4Abi,
          functionName: 'swapExactInput',
          args: [amountIn, minimumAmountOut, baseForQuote, false, recipient, BigInt(Math.floor(Date.now() / 1000) + 600)],
        }),
      },
      approvalRequirement: { token: tokenIn, spender: curveAddress, amount: amountIn },
      baseForQuote,
    };
  })();
}

async function getReviewedCurveSnapshot(client, curveAddress) {
  const blockNumber = await resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality);
  const core = {
    configRegistry: launch.configRegistry,
    launchFactory: launch.factory,
    graduationAdapter: launch.graduationAdapter,
    feePolicy: launch.feePolicy,
  };
  await verifyAmmoraV4CoreAtBlock(client, core, blockNumber);
  const sdk = curveClient(client, curveAddress);
  const state = await sdk.getStateAtBlock(blockNumber);
  const factoryToken = await client.readContract({
    address: launch.factory,
    abi: ammoraLaunchFactoryV4Abi,
    functionName: 'tokenForCurve',
    args: [curveAddress],
    blockNumber,
  });
  if (factoryToken === zeroAddress || factoryToken.toLowerCase() !== state.baseToken.toLowerCase()
    || state.feePolicy.toLowerCase() !== launch.feePolicy.toLowerCase()
    || state.feePolicyVersion !== AMMORA_FEE_POLICY_VERSION) {
    throw new Error('Curve provenance, V4 factory binding or immutable fee-policy version failed at the reviewed block.');
  }
  return { blockNumber, state, sdk };
}

export async function executeCurveSwap(snapshot, side, amountText, account) {
  assertAddress(account, 'Wallet address');
  await assertLiveWallet(account);
  const client = getPublicClient();
  const inputDecimals = side === 'sell' ? snapshot.baseDecimals : snapshot.quoteDecimals;
  const amountIn = parseUnits(String(amountText).trim(), inputDecimals);
  if (amountIn <= 0n) throw new Error('Trade amount must be positive.');

  let reviewed = await getReviewedCurveSnapshot(client, snapshot.curveAddress);
  if (Number(reviewed.state.status) !== 1) throw new Error('The curve is no longer Active. Refresh its state before trading.');
  let plan = await buildExplicitCurvePlan(client, snapshot.curveAddress, reviewed.state, reviewed.blockNumber, amountIn, side, account);

  const walletClient = createConnectedWalletClient();
  const allowance = await client.readContract({
    address: plan.approvalRequirement.token,
    abi: erc20Abi,
    functionName: 'allowance',
    args: [account, plan.approvalRequirement.spender],
    blockNumber: reviewed.blockNumber,
  });
  if (allowance < plan.approvalRequirement.amount) {
    await assertLiveWallet(account);
    const approvalHash = await walletClient.writeContract({
      address: plan.approvalRequirement.token,
      abi: erc20Abi,
      functionName: 'approve',
      args: [plan.approvalRequirement.spender, plan.approvalRequirement.amount],
      account,
      chain: ammoraChain,
    });
    const approvalReceipt = await client.waitForTransactionReceipt({ hash: approvalHash });
    if (approvalReceipt.status !== 'success') throw new Error('Exact token approval reverted. The swap was not submitted.');
  }

  // Re-read a new confirmed snapshot after any approval transaction; never sign stale calldata.
  reviewed = await getReviewedCurveSnapshot(client, snapshot.curveAddress);
  if (Number(reviewed.state.status) !== 1) throw new Error('Curve state changed during approval. No swap was submitted.');
  plan = await buildExplicitCurvePlan(client, snapshot.curveAddress, reviewed.state, reviewed.blockNumber, amountIn, side, account);
  const currentAllowance = await client.readContract({
    address: plan.approvalRequirement.token,
    abi: erc20Abi,
    functionName: 'allowance',
    args: [account, plan.approvalRequirement.spender],
  });
  if (currentAllowance < amountIn) throw new Error('Required allowance is no longer available. Review and approve again.');

  await assertLiveWallet(account);
  await client.call({ account, to: plan.transaction.to, data: plan.transaction.data });
  const hash = await walletClient.sendTransaction({
    account,
    to: plan.transaction.to,
    data: plan.transaction.data,
    chain: ammoraChain,
  });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') return { status: 'reverted', hash, blockNumber: String(receipt.blockNumber) };

  const parsed = parseAmmoraV4SwapReceipt(receipt, snapshot.curveAddress, {
    trader: account,
    recipient: account,
    baseForQuote: plan.baseForQuote,
    requestedAmountIn: amountIn,
    minimumAmountOut: plan.quote.minimumAmountOut,
  });
  return {
    status: 'confirmed',
    hash,
    blockNumber: String(receipt.blockNumber),
    amountIn: parsed.consumedAmountIn.toString(),
    amountOut: parsed.amountOut.toString(),
    amountLeft: parsed.amountLeft.toString(),
    fee: parsed.fee.toString(),
    outputSymbol: side === 'sell' ? snapshot.quoteSymbol : snapshot.baseSymbol,
    outputDecimals: side === 'sell' ? snapshot.quoteDecimals : snapshot.baseDecimals,
  };
}

export async function executeCurveMigration(snapshot, account) {
  assertAddress(account, 'Wallet address');
  await assertLiveWallet(account);
  const client = getPublicClient();
  const reviewed = await getReviewedCurveSnapshot(client, snapshot.curveAddress);
  const { state, blockNumber } = reviewed;

  if (Number(state.status) === 3 && state.canonicalPool !== zeroAddress) {
    return { status: 'already_migrated', canonicalPool: state.canonicalPool };
  }
  if (Number(state.status) !== 2) {
    throw new Error('Migration requires ReadyToMigrate (status 2). The app will not submit a final fill automatically.');
  }

  const plan = await reviewed.sdk.planMigrateAtBlock(blockNumber);
  await client.call({ account, to: plan.transaction.to, data: plan.transaction.data, blockNumber });
  await assertLiveWallet(account);
  const walletClient = createConnectedWalletClient();
  const hash = await walletClient.sendTransaction({
    account,
    to: plan.transaction.to,
    data: plan.transaction.data,
    chain: ammoraChain,
  });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') return { status: 'reverted', hash, blockNumber: String(receipt.blockNumber) };

  const confirmedHead = await resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality);
  if (confirmedHead < receipt.blockNumber) {
    return {
      status: 'confirmed_unreconciled',
      hash,
      blockNumber: String(receipt.blockNumber),
      message: 'Migration receipt succeeded but is not yet inside the SDK confirmation window. Keep this hash and reconcile; do not submit migration again.',
    };
  }
  const migratedState = await reviewed.sdk.getStateAtBlock(receipt.blockNumber);
  const migratedEvent = parseAmmoraV4MigratedReceipt(receipt, snapshot.curveAddress);
  if (Number(migratedState.status) !== 3 || migratedState.canonicalPool.toLowerCase() !== migratedEvent.canonicalPool.toLowerCase()) {
    throw new Error('Migration receipt event and confirmed curve state do not agree. Keep the transaction hash for manual reconciliation.');
  }
  return {
    status: 'confirmed',
    hash,
    blockNumber: String(receipt.blockNumber),
    canonicalPool: migratedEvent.canonicalPool,
    asOfBlock: String(confirmedHead),
  };
}

export function formatCurveAmount(raw, decimals, maximumFractionDigits = 6) {
  const formatted = formatUnits(BigInt(raw), decimals);
  const [whole, fraction = ''] = formatted.split('.');
  return fraction ? whole + '.' + fraction.slice(0, maximumFractionDigits).replace(/0+$/, '') : whole;
}
