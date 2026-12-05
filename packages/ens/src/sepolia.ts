/** ENSv2 contracts on Sepolia (docs.ens.domains/learn/deployments, contracts-v2 deploy 07e55a05). */
export const SEPOLIA_ENS = {
  ethRegistrar: "0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3",
  ethRegistry: "0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4",
  verifiableFactory: "0xDa70306C98E97eCe36F997a21368e53298572991",
  permissionedResolverImpl: "0x115eb53F0c60696633855F90b138178Fb40b2b2C",
  userRegistryImpl: "0x9BD8a88719068D09ecee662f36C0E3856708366a",
  /** Test USDC the .eth registrar takes on Sepolia; anyone can mint it. */
  mockUsdc: "0x240b0316Df57887DBBE58b586508b19e633a14aa",
} as const;

export const SEPOLIA_CHAIN_ID = 11155111;

// Registry roles (RegistryRolesLib)
export const ROLE_REGISTRAR = 1n << 0n;
export const ROLE_UNREGISTER = 1n << 12n;
export const ROLE_RENEW = 1n << 16n;
export const ROLE_SET_SUBREGISTRY = 1n << 20n;
export const ROLE_SET_RESOLVER = 1n << 24n;
const admin = (role: bigint) => role << 128n;
export const ROLE_CAN_TRANSFER_ADMIN = (1n << 28n) << 128n;
/** What a subname owner gets (same as ens-cli's default). */
export const SUBNAME_OWNER_ROLES =
  ROLE_UNREGISTER |
  ROLE_RENEW |
  ROLE_SET_SUBREGISTRY |
  ROLE_SET_RESOLVER |
  admin(ROLE_UNREGISTER) |
  admin(ROLE_RENEW) |
  admin(ROLE_SET_SUBREGISTRY) |
  admin(ROLE_SET_RESOLVER) |
  ROLE_CAN_TRANSFER_ADMIN;

export const ALL_ROLES = BigInt(
  "0x1111111111111111111111111111111111111111111111111111111111111111",
);
