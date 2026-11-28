import test from 'node:test';
import assert from 'node:assert/strict';
import * as sdk from '@ammora-protocol/sdk';

const requiredExports = [
  'AMMORA_FEE_POLICY_VERSION',
  'AmmoraV4MigrationMode',
  'AmmoraV4LaunchCurveClient',
  'AmmoraSwapClient',
  'DammV2Client',
  'assertAmmoraV4Config',
  'buildCreateAmmoraV4Config',
  'buildSingleSegmentCurve',
  'concentratedDepositQuote',
  'getAmmoraV4ConfigAtBlock',
  'parseAmmoraV4ConfigCreatedReceipt',
  'ammoraLaunchFactoryV4Abi',
  'ammoraLaunchPoolV4Abi',
  'classifyAmmoraV4ExactInputFill',
  'giwaSepoliaAutoRoute',
  'giwaSepoliaAutoRouteDeployment',
  'parseAmmoraV4MigratedReceipt',
  'parseAmmoraV4SwapReceipt',
  'resolveAmmoraFinalizedHead',
  'verifyAmmoraV4CoreAtBlock',
  'ammConcentratedPositionManagerV3Abi',
  'buildClaimFeeVaultFor',
  'createAmmoraDeploymentSource',
  'feeVaultAbi',
  'giwaSepoliaAutoRoutePoolProfiles',
];

test('installed Ammora SDK exposes every API used by the launchpad workspace', () => {
  const missing = requiredExports.filter((name) => !(name in sdk));
  assert.deepEqual(missing, [], 'Missing SDK exports: ' + missing.join(', '));
});

test('GIWA Sepolia deployment is the reviewed V4 auto-route profile', () => {
  assert.equal(sdk.giwaSepoliaAutoRoute.chainId, 91342);
  assert.equal(sdk.giwaSepoliaAutoRouteDeployment.chain.id, 91342);
  assert.equal(sdk.giwaSepoliaAutoRouteDeployment.contracts.launch.protocolVersion, 4);
});
