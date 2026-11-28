import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, EmptyState, Field, Panel, SectionTitle, Status } from '../components/Primitives.jsx';
import Icon from '../components/Icons.jsx';
import LiquidityLab from './LiquidityLab.jsx';
import {
  createNewConfig,
  discoverRecentLaunches,
  executeCurveMigration,
  executeCurveSwap,
  formatCurveAmount,
  inspectCurve,
  previewNewConfig,
  quoteCurveInput,
} from '../lib/launchpad.js';
import { shortAddress } from '../lib/wallet.js';

const statusLabel = { 0: 'Uninitialized', 1: 'Active', 2: 'Ready to Migrate', 3: 'Migrated' };

export default function Launchpad({ configReview, onNavigate, walletAddress, walletChainId, onConnect }) {
  const [section, setSection] = useState('terminal');
  const [templateId, setTemplateId] = useState('');
  const [saleSupply, setSaleSupply] = useState('');
  const [quoteThreshold, setQuoteThreshold] = useState('');
  const [configPreview, setConfigPreview] = useState(null);
  const [launches, setLaunches] = useState([]);
  const [scanWarnings, setScanWarnings] = useState([]);
  const [scanBlock, setScanBlock] = useState('');
  const [scanning, setScanning] = useState(false);
  const [curveAddress, setCurveAddress] = useState('');
  const [snapshot, setSnapshot] = useState(null);
  const [amount, setAmount] = useState('0.001');
  const [side, setSide] = useState('buy');
  const [quote, setQuote] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const refreshLaunches = useCallback(async () => {
    setScanning(true);
    setScanWarnings([]);
    try {
      const result = await discoverRecentLaunches();
      setLaunches(result.items);
      setScanWarnings(result.warnings);
      setScanBlock(result.head);
    } catch (cause) {
      setError(cause?.shortMessage || cause?.message || 'Recent launches could not be loaded.');
    } finally {
      setScanning(false);
    }
  }, []);

  useEffect(() => { void refreshLaunches(); }, [refreshLaunches]);

  const loadCurve = useCallback(async (value) => {
    setBusy(true);
    setError('');
    setMessage('');
    setQuote(null);
    setSnapshot(null);
    try {
      const result = await inspectCurve(value);
      setCurveAddress(value);
      setSnapshot(result);
    } catch (cause) {
      setError(cause?.shortMessage || cause?.message || 'Curve inspection failed.');
    } finally {
      setBusy(false);
    }
  }, []);

  const currentStatus = snapshot ? Number(snapshot.state.status) : null;
  const canTrade = currentStatus === 1 && walletAddress && walletChainId === 91342;
  const progress = snapshot?.progress;

  const requestQuote = async () => {
    if (!snapshot) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await quoteCurveInput(snapshot, side, amount);
      setQuote(result);
    } catch (cause) {
      setQuote(null);
      setError(cause?.shortMessage || cause?.message || 'A fresh executable quote could not be generated.');
    } finally {
      setBusy(false);
    }
  };

  const submitTrade = async () => {
    if (!snapshot || !walletAddress || walletChainId !== 91342) return;
    setBusy(true);
    setError('');
    setMessage('');
    setQuote(null);
    try {
      const result = await executeCurveSwap(snapshot, side, amount, walletAddress);
      if (result.status === 'reverted') {
        setMessage('The transaction was mined but reverted. No successful swap is recorded.');
      } else {
        setMessage('Swap confirmed in block ' + result.blockNumber + '. Receipt-verified output: ' +
          formatCurveAmount(result.amountOut, result.outputDecimals) + ' ' + result.outputSymbol +
          '. Input consumed: ' + formatCurveAmount(result.amountIn, side === 'sell' ? snapshot.baseDecimals : snapshot.quoteDecimals) +
          '. Unspent input: ' + formatCurveAmount(result.amountLeft, side === 'sell' ? snapshot.baseDecimals : snapshot.quoteDecimals) +
          '. Fee: ' + formatCurveAmount(result.fee, side === 'sell' ? snapshot.baseDecimals : snapshot.quoteDecimals) + '.');
      }
    } catch (cause) {
      setError(cause?.shortMessage || cause?.message || 'Swap failed before confirmation.');
    } finally {
      setBusy(false);
    }
  };

  const migrate = async () => {
    if (!snapshot || !walletAddress || walletChainId !== 91342) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await executeCurveMigration(snapshot, walletAddress);
      if (result.status === 'reverted') {
        setMessage('Migration transaction reverted. No pool is marked as created.');
      } else if (result.status === 'already_migrated') {
        setMessage('This curve is already migrated. Canonical pool: ' + result.canonicalPool);
      } else if (result.status === 'confirmed_unreconciled') {
        setMessage(result.message + ' Transaction: ' + result.hash);
      } else {
        setMessage('Migration confirmed. Canonical pool: ' + result.canonicalPool);
      }
      await loadCurve(snapshot.curveAddress);
    } catch (cause) {
      setError(cause?.shortMessage || cause?.message || 'Migration could not be completed.');
    } finally {
      setBusy(false);
    }
  };

  const buildConfigPreview = async () => {
    if (!walletAddress || walletChainId !== 91342) {
      setError('Connect a wallet on GIWA Sepolia to preview a Config with its immutable owner address.');
      return;
    }
    setBusy(true); setError(''); setMessage(''); setConfigPreview(null);
    try {
      const result = await previewNewConfig({ templateId, saleSupplyText: saleSupply, quoteThresholdText: quoteThreshold, owner: walletAddress });
      setConfigPreview(result);
      setMessage('SDK validation and economic reconciliation passed at confirmed block ' + result.blockNumber + '. This is a preview; no Config has been created yet.');
    } catch (cause) {
      setError(cause?.shortMessage || cause?.message || 'Config preview failed.');
    } finally { setBusy(false); }
  };

  const submitConfig = async () => {
    if (!configPreview || !walletAddress || walletChainId !== 91342) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await createNewConfig(configPreview, walletAddress);
      if (result.status === 'reverted') {
        setMessage('Config creation transaction reverted. No Config is recorded as created.');
      } else {
        setMessage('New Config #' + result.configId + ' created and verified against Registry storage. Hash: ' + result.configHash);
        setConfigPreview(null);
      }
    } catch (cause) {
      setError(cause?.shortMessage || cause?.message || 'Config creation failed before confirmation.');
    } finally { setBusy(false); }
  };

  const progressLabel = useMemo(() => {
    if (!progress) return '—';
    return Math.min(100, progress.progressBps / 100).toFixed(2) + '%';
  }, [progress]);

  return (
    <div className="page-stack">
      <SectionTitle
        kicker="AMMORA V4 / LIVE WORKSPACE"
        title="Launchpad & Curve Terminal"
        description="Discover launches from the selected V4 factory, inspect live ALC state, request SDK quotes and trade only when the curve is Active."
        right={<div className="hero-tag"><span className="hero-tag-dot" />GIWA SEPOLIA · TESTNET</div>}
      />

      <div className="workspace-tabs" role="tablist" aria-label="Launchpad workspace">
        <button className={section === 'terminal' ? 'active' : ''} onClick={() => setSection('terminal')} role="tab" aria-selected={section === 'terminal'}>
          <Icon name="activity" size={16} /> Curve Terminal
        </button>
        <button className={section === 'policy' ? 'active' : ''} onClick={() => setSection('policy')} role="tab" aria-selected={section === 'policy'}>
          <Icon name="shield" size={16} /> Config Policy
        </button>
        <button className={section === 'builder' ? 'active' : ''} onClick={() => setSection('builder')} role="tab" aria-selected={section === 'builder'}>
          <Icon name="plus" size={16} /> Config Builder
        </button>
      </div>

      {section === 'policy' ? (
        <LiquidityLab configReview={configReview} onNavigate={onNavigate} />
      ) : section === 'builder' ? (
        <>
          <Panel eyebrow="IMMUTABLE V4 CONFIG" title="Build a New Config">
            <p className="panel-description">Derive a new concentrated-graduation Config from an enabled, reviewed template. The SDK calculates the curve, destination liquidity, migration base reserve, vesting allocation and total supply together. No token is created in this step.</p>
            <div className="config-builder-grid">
              <Field label="Template Config ID" hint="Choose an enabled template after reviewing its complete on-chain policy. Config #6 is blocked.">
                <input value={templateId} onChange={(event) => { setTemplateId(event.target.value.replace(/[^0-9]/g, '')); setConfigPreview(null); }} inputMode="numeric" placeholder="Enter Config ID" />
              </Field>
              <Field label="Sale Allocation" hint="Human-readable token units; SDK converts using template decimals.">
                <input value={saleSupply} onChange={(event) => { setSaleSupply(event.target.value); setConfigPreview(null); }} inputMode="decimal" placeholder="e.g. 700000000" />
              </Field>
              <Field label="Graduation Quote Threshold" hint="Human-readable WETH units.">
                <input value={quoteThreshold} onChange={(event) => { setQuoteThreshold(event.target.value); setConfigPreview(null); }} inputMode="decimal" placeholder="e.g. 10" />
              </Field>
              <Field label="Immutable Config Owner" hint="The connected wallet becomes Config owner.">
                <input value={walletAddress || ''} readOnly placeholder="Connect Wallet" />
              </Field>
            </div>
            <div className="curve-trade-actions">
              {!walletAddress && <Button variant="secondary" onClick={onConnect}>Connect Wallet</Button>}
              <Button onClick={buildConfigPreview} disabled={busy || !templateId || !saleSupply || !quoteThreshold || !walletAddress || walletChainId !== 91342} icon="shield">Validate & Preview Config</Button>
            </div>
            {configPreview && (
              <div className="config-economics">
                <div className="config-economics-heading">
                  <div><span className="eyebrow">SDK-VALIDATED ECONOMICS</span><strong>Graduation Reconciliation</strong></div>
                  <Status tone="success">Preview Passed</Status>
                </div>
                <div className="readout-line"><span>Template Hash</span><strong className="mono">{configPreview.templateHash.slice(0, 14)}…</strong></div>
                <div className="readout-line"><span>Confirmed Block</span><strong className="mono">{configPreview.blockNumber}</strong></div>
                <div className="readout-line"><span>Sale Allocation</span><strong>{formatCurveAmount(configPreview.economics.saleAllocationRaw, configPreview.tokenDecimals)} tokens</strong></div>
                <div className="readout-line"><span>Gross Migration Base</span><strong>{formatCurveAmount(configPreview.economics.grossMigrationBaseRaw, configPreview.tokenDecimals)} tokens</strong></div>
                <div className="readout-line"><span>Gross Migration Quote</span><strong>{formatCurveAmount(configPreview.economics.grossMigrationQuoteRaw, configPreview.quoteDecimals)} {configPreview.quoteSymbol}</strong></div>
                <div className="readout-line"><span>Migration Quote Fee</span><strong>{formatCurveAmount(configPreview.economics.migrationQuoteFeeRaw, configPreview.quoteDecimals)} {configPreview.quoteSymbol}</strong></div>
                <div className="readout-line"><span>Locked Base Vesting</span><strong>{formatCurveAmount(configPreview.economics.lockedBaseRaw, configPreview.tokenDecimals)} tokens</strong></div>
                <div className="readout-line"><span>Quote Surplus to Protocol</span><strong>{formatCurveAmount(configPreview.economics.quoteSurplusToProtocolRaw, configPreview.quoteDecimals)} {configPreview.quoteSymbol}</strong></div>
                <div className="readout-line"><span>Total Token Supply</span><strong>{formatCurveAmount(configPreview.economics.totalSupplyRaw, configPreview.tokenDecimals)} tokens</strong></div>
                <div className="inline-warning">This preview inherits the template's fee schedule, recipients, vesting and LP policy. Review those immutable fields before creating the Config. Config creation is a separate wallet transaction; it does not create a token.</div>
                <Button onClick={submitConfig} disabled={busy || !walletAddress || walletChainId !== 91342} icon="wallet">Create Config with Wallet</Button>
              </div>
            )}
          </Panel>
          {error && <div className="inline-error" role="alert">{error}</div>}
          {message && <div className="inline-success" role="status">{message}</div>}
        </>
      ) : (
        <>
          <Panel eyebrow="ON-CHAIN DISCOVERY" title="Recent Ammora Launches" action={<Button variant="secondary" onClick={refreshLaunches} disabled={scanning} icon="refresh">{scanning ? 'Scanning…' : 'Refresh'}</Button>}>
            <p className="panel-description">LaunchCreated events are read from the SDK-selected auto-route V4 factory. This list is limited to the most recent 100,000 blocks; it is not a global token directory.</p>
            {scanBlock && <div className="readout-line"><span>Scanned through block</span><strong className="mono">{scanBlock}</strong></div>}
            {scanWarnings.length > 0 && <div className="inline-warning">{scanWarnings.length} block range(s) could not be read. The list may be incomplete; refresh after RPC recovery.</div>}
            {launches.length ? (
              <div className="launch-discovery-list">
                {launches.map((item) => (
                  <button className="launch-discovery-row" key={item.curve} onClick={() => void loadCurve(item.curve)}>
                    <span className="launch-discovery-symbol">{String(item.symbol || '??').slice(0, 3)}</span>
                    <span className="launch-discovery-copy">
                      <strong>{item.name || 'Token'} <small>${item.symbol || 'UNKNOWN'}</small></strong>
                      <span>Config #{String(item.configId)} · {shortAddress(item.curve)}</span>
                    </span>
                    <Icon name="chevron-right" size={17} />
                  </button>
                ))}
              </div>
            ) : (
              <EmptyState icon="activity" title={scanning ? 'Scanning Recent Blocks' : 'No Recent Launches Found'}>
                {scanning ? 'Reading LaunchCreated events from GIWA Sepolia.' : 'No launches were found in the scanned block range. You can inspect a curve address directly below.'}
              </EmptyState>
            )}
          </Panel>

          <Panel eyebrow="CURVE INSPECTION" title="Inspect a V4 Curve">
            <div className="curve-address-form">
              <Field label="Curve Contract Address" hint="Paste the curve address from a confirmed LaunchCreated receipt.">
                <input value={curveAddress} onChange={(event) => setCurveAddress(event.target.value.trim())} placeholder="0x…" spellCheck="false" autoCapitalize="off" />
              </Field>
              <Button onClick={() => void loadCurve(curveAddress)} disabled={busy || !curveAddress} icon="search">Inspect Curve</Button>
            </div>
            {error && <div className="inline-error" role="alert">{error}</div>}
            {message && <div className="inline-success" role="status">{message}</div>}
            {snapshot && (
              <>
                <div className="curve-summary-grid">
                  <div className="curve-summary-card"><span>CURVE STATUS</span><strong>{statusLabel[currentStatus] || 'Unknown'}</strong><small>Status {currentStatus}</small></div>
                  <div className="curve-summary-card"><span>GRADUATION PROGRESS</span><strong>{progressLabel}</strong><small>{formatCurveAmount(progress.current, snapshot.quoteDecimals)} / {formatCurveAmount(progress.target, snapshot.quoteDecimals)} {snapshot.quoteSymbol}</small></div>
                  <div className="curve-summary-card"><span>BASE RESERVE</span><strong>{formatCurveAmount(snapshot.state.baseReserve, snapshot.baseDecimals, 4)}</strong><small>{snapshot.baseSymbol}</small></div>
                  <div className="curve-summary-card"><span>QUOTE RESERVE</span><strong>{formatCurveAmount(snapshot.state.quoteReserve, snapshot.quoteDecimals, 4)}</strong><small>{snapshot.quoteSymbol}</small></div>
                </div>
                <div className="curve-detail-list">
                  <div className="readout-line"><span>Curve</span><strong className="mono">{shortAddress(snapshot.curveAddress)}</strong></div>
                  <div className="readout-line"><span>Base Token</span><strong className="mono">{shortAddress(snapshot.state.baseToken)} · {snapshot.baseSymbol}</strong></div>
                  <div className="readout-line"><span>Quote Token</span><strong className="mono">{shortAddress(snapshot.state.quoteToken)} · {snapshot.quoteSymbol}</strong></div>
                  <div className="readout-line"><span>Creator</span><strong className="mono">{shortAddress(snapshot.state.creator)}</strong></div>
                  <div className="readout-line"><span>Config ID</span><strong>{String(snapshot.state.configId)}</strong></div>
                  <div className="readout-line"><span>Snapshot Block</span><strong className="mono">{snapshot.blockNumber}</strong></div>
                  {currentStatus === 3 && <div className="readout-line"><span>Canonical Pool</span><strong className="mono">{shortAddress(snapshot.state.canonicalPool)}</strong></div>}
                </div>
              </>
            )}
          </Panel>

          {snapshot && currentStatus === 1 && (
            <Panel eyebrow="PRE-GRADUATION ALC" title="Buy & Sell">
              <p className="panel-description">Quotes are read at the inspected block. Before signing, the SDK rebuilds the order against fresh state, rejects partial fills, applies 1% slippage protection and requests only the required ERC-20 allowance.</p>
              <div className="swap-toggle">
                <button className={side === 'buy' ? 'active' : ''} onClick={() => { setSide('buy'); setQuote(null); }}>Buy {snapshot.baseSymbol}</button>
                <button className={side === 'sell' ? 'active' : ''} onClick={() => { setSide('sell'); setQuote(null); }}>Sell {snapshot.baseSymbol}</button>
              </div>
              <Field label={'Amount In (' + (side === 'sell' ? snapshot.baseSymbol : snapshot.quoteSymbol) + ')'}>
                <input inputMode="decimal" value={amount} onChange={(event) => { setAmount(event.target.value); setQuote(null); }} placeholder="0.001" />
              </Field>
              <div className="curve-trade-actions">
                <Button variant="secondary" onClick={requestQuote} disabled={busy || !amount} icon="calculator">Get Quote</Button>
                <Button onClick={submitTrade} disabled={busy || !canTrade} icon="wallet">{busy ? 'Processing…' : 'Trade with Wallet'}</Button>
              </div>
              {quote && (
                <div className="quote-result">
                  <span>SDK Expected Output · Block {quote.blockNumber}</span>
                  <strong>{formatCurveAmount(quote.amountOut, quote.outputDecimals)} {quote.outputSymbol}</strong>
                  <small>Input {formatCurveAmount(quote.amountIn, quote.inputDecimals)} {quote.inputSymbol} · Fee {formatCurveAmount(quote.fee, quote.inputDecimals)} {quote.inputSymbol}</small>
                </div>
              )}
              {!walletAddress && <Button block variant="secondary" onClick={onConnect}>Connect Wallet to Trade</Button>}
              {walletAddress && walletChainId !== 91342 && <div className="inline-warning">Switch your wallet to GIWA Sepolia (91342) before trading.</div>}
            </Panel>
          )}

          {snapshot && currentStatus === 2 && (
            <Panel eyebrow="GRADUATION" title="Ready to Migrate">
              <div className="inline-warning">The curve reports ReadyToMigrate. Migration is a separate transaction; this action does not execute another buy or final fill.</div>
              <Button onClick={migrate} disabled={busy || !walletAddress || walletChainId !== 91342}>{busy ? 'Preparing Migration…' : 'Review Migration in Wallet'}</Button>
              {!walletAddress && <Button variant="secondary" onClick={onConnect}>Connect Wallet</Button>}
            </Panel>
          )}

          {snapshot && currentStatus === 3 && (
            <Panel eyebrow="POST-GRADUATION" title="Canonical Pool Identified">
              <Status tone="success">Migration State Confirmed</Status>
              <p className="panel-description">This curve has migrated. The canonical pool address below is read from the V4 curve state. Curve trading is disabled after migration; post-graduation ARL trading and LP position management are separate modules.</p>
              <div className="mono">{snapshot.state.canonicalPool}</div>
            </Panel>
          )}
        </>
      )}
    </div>
  );
}
