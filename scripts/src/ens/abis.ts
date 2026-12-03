// ABI fragments for the ENSv2 Sepolia contracts, taken from the deployed artifacts in
// ensdomains/contracts-v2 (deploy commit 07e55a05, contracts/deployments/sepolia).

export const ethRegistrarAbi = [
  {
    inputs: [{ internalType: "bytes32", name: "commitment", type: "bytes32" }],
    name: "commit",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { internalType: "string", name: "label", type: "string" },
      { internalType: "uint64", name: "duration", type: "uint64" },
      { internalType: "contract IERC20", name: "paymentToken", type: "address" },
    ],
    name: "getRegisterPrice",
    outputs: [
      { internalType: "uint256", name: "base", type: "uint256" },
      { internalType: "uint256", name: "premium", type: "uint256" },
    ],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ internalType: "string", name: "label", type: "string" }],
    name: "isAvailable",
    outputs: [{ internalType: "bool", name: "", type: "bool" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { internalType: "string", name: "label", type: "string" },
      { internalType: "address", name: "owner", type: "address" },
      { internalType: "bytes32", name: "secret", type: "bytes32" },
      { internalType: "contract IRegistry", name: "subregistry", type: "address" },
      { internalType: "address", name: "resolver", type: "address" },
      { internalType: "uint64", name: "duration", type: "uint64" },
      { internalType: "bytes32", name: "referrer", type: "bytes32" },
    ],
    name: "makeCommitment",
    outputs: [{ internalType: "bytes32", name: "", type: "bytes32" }],
    stateMutability: "pure",
    type: "function",
  },
  {
    inputs: [
      { internalType: "string", name: "label", type: "string" },
      { internalType: "address", name: "owner", type: "address" },
      { internalType: "bytes32", name: "secret", type: "bytes32" },
      { internalType: "contract IRegistry", name: "subregistry", type: "address" },
      { internalType: "address", name: "resolver", type: "address" },
      { internalType: "uint64", name: "duration", type: "uint64" },
      { internalType: "contract IERC20", name: "paymentToken", type: "address" },
      { internalType: "bytes32", name: "referrer", type: "bytes32" },
    ],
    name: "register",
    outputs: [{ internalType: "uint256", name: "tokenId", type: "uint256" }],
    stateMutability: "nonpayable",
    type: "function",
  },
] as const;

export const ethRegistryAbi = [
  {
    inputs: [{ internalType: "string", name: "label", type: "string" }],
    name: "getResolver",
    outputs: [{ internalType: "address", name: "", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ internalType: "uint256", name: "anyId", type: "uint256" }],
    name: "getState",
    outputs: [
      {
        components: [
          { internalType: "enum IPermissionedRegistry.Status", name: "status", type: "uint8" },
          { internalType: "uint64", name: "expiry", type: "uint64" },
          { internalType: "address", name: "latestOwner", type: "address" },
          { internalType: "uint256", name: "tokenId", type: "uint256" },
          { internalType: "uint256", name: "resource", type: "uint256" },
        ],
        internalType: "struct IPermissionedRegistry.State",
        name: "state",
        type: "tuple",
      },
    ],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ internalType: "string", name: "label", type: "string" }],
    name: "getSubregistry",
    outputs: [{ internalType: "contract IRegistry", name: "", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ internalType: "uint256", name: "tokenId", type: "uint256" }],
    name: "ownerOf",
    outputs: [{ internalType: "address", name: "", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { internalType: "uint256", name: "anyId", type: "uint256" },
      { internalType: "address", name: "resolver", type: "address" },
    ],
    name: "setResolver",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { internalType: "uint256", name: "anyId", type: "uint256" },
      { internalType: "contract IRegistry", name: "registry", type: "address" },
    ],
    name: "setSubregistry",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
] as const;

export const userRegistryAbi = [
  {
    inputs: [{ internalType: "string", name: "label", type: "string" }],
    name: "getResolver",
    outputs: [{ internalType: "address", name: "", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ internalType: "uint256", name: "anyId", type: "uint256" }],
    name: "getState",
    outputs: [
      {
        components: [
          { internalType: "enum IPermissionedRegistry.Status", name: "status", type: "uint8" },
          { internalType: "uint64", name: "expiry", type: "uint64" },
          { internalType: "address", name: "latestOwner", type: "address" },
          { internalType: "uint256", name: "tokenId", type: "uint256" },
          { internalType: "uint256", name: "resource", type: "uint256" },
        ],
        internalType: "struct IPermissionedRegistry.State",
        name: "state",
        type: "tuple",
      },
    ],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ internalType: "string", name: "label", type: "string" }],
    name: "getSubregistry",
    outputs: [{ internalType: "contract IRegistry", name: "", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { internalType: "uint256", name: "roleBitmap", type: "uint256" },
      { internalType: "address", name: "account", type: "address" },
    ],
    name: "grantRootRoles",
    outputs: [{ internalType: "bool", name: "", type: "bool" }],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { internalType: "uint256", name: "roleBitmap", type: "uint256" },
      { internalType: "address", name: "account", type: "address" },
    ],
    name: "hasRootRoles",
    outputs: [{ internalType: "bool", name: "", type: "bool" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      {
        components: [
          { internalType: "address", name: "account", type: "address" },
          { internalType: "uint256", name: "roleBitmap", type: "uint256" },
        ],
        internalType: "struct Grant[]",
        name: "grants",
        type: "tuple[]",
      },
    ],
    name: "initialize",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [{ internalType: "uint256", name: "tokenId", type: "uint256" }],
    name: "ownerOf",
    outputs: [{ internalType: "address", name: "", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { internalType: "string", name: "label", type: "string" },
      { internalType: "address", name: "owner", type: "address" },
      { internalType: "contract IRegistry", name: "registry", type: "address" },
      { internalType: "address", name: "resolver", type: "address" },
      { internalType: "uint256", name: "roleBitmap", type: "uint256" },
      { internalType: "uint64", name: "expiry", type: "uint64" },
    ],
    name: "register",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { internalType: "uint256", name: "anyId", type: "uint256" },
      { internalType: "address", name: "resolver", type: "address" },
    ],
    name: "setResolver",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { internalType: "uint256", name: "anyId", type: "uint256" },
      { internalType: "contract IRegistry", name: "registry", type: "address" },
    ],
    name: "setSubregistry",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [{ internalType: "uint256", name: "anyId", type: "uint256" }],
    name: "unregister",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
] as const;

export const verifiableFactoryAbi = [
  {
    anonymous: false,
    inputs: [
      { indexed: true, internalType: "address", name: "sender", type: "address" },
      { indexed: true, internalType: "address", name: "proxyAddress", type: "address" },
      { indexed: false, internalType: "uint256", name: "salt", type: "uint256" },
      { indexed: false, internalType: "address", name: "implementation", type: "address" },
    ],
    name: "ProxyDeployed",
    type: "event",
  },
  {
    inputs: [
      { internalType: "address", name: "implementation", type: "address" },
      { internalType: "uint256", name: "salt", type: "uint256" },
      { internalType: "bytes", name: "data", type: "bytes" },
    ],
    name: "deployProxy",
    outputs: [{ internalType: "address", name: "proxy", type: "address" }],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [],
    name: "proxyLogic",
    outputs: [{ internalType: "address", name: "", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
] as const;

export const permissionedResolverAbi = [
  {
    inputs: [
      { internalType: "bytes", name: "setter", type: "bytes" },
      { internalType: "address", name: "account", type: "address" },
    ],
    name: "grantSetterRoles",
    outputs: [{ internalType: "bool", name: "", type: "bool" }],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { internalType: "uint256", name: "roleBitmap", type: "uint256" },
      { internalType: "address", name: "account", type: "address" },
    ],
    name: "hasRootRoles",
    outputs: [{ internalType: "bool", name: "", type: "bool" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      {
        components: [
          { internalType: "address", name: "account", type: "address" },
          { internalType: "uint256", name: "roleBitmap", type: "uint256" },
        ],
        internalType: "struct Grant[]",
        name: "grants",
        type: "tuple[]",
      },
      { internalType: "bytes[]", name: "calls", type: "bytes[]" },
    ],
    name: "initialize",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [{ internalType: "bytes[]", name: "calls", type: "bytes[]" }],
    name: "multicall",
    outputs: [{ internalType: "bytes[]", name: "results", type: "bytes[]" }],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { internalType: "bytes", name: "name", type: "bytes" },
      { internalType: "uint256", name: "coinType", type: "uint256" },
      { internalType: "bytes", name: "addressBytes", type: "bytes" },
    ],
    name: "setAddress",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { internalType: "bytes", name: "name", type: "bytes" },
      { internalType: "string", name: "key", type: "string" },
      { internalType: "bytes", name: "value", type: "bytes" },
    ],
    name: "setData",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { internalType: "bytes", name: "name", type: "bytes" },
      { internalType: "string", name: "key", type: "string" },
      { internalType: "string", name: "value", type: "string" },
    ],
    name: "setText",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
] as const;

export const mockUsdcAbi = [
  {
    inputs: [
      { internalType: "address", name: "owner", type: "address" },
      { internalType: "address", name: "spender", type: "address" },
    ],
    name: "allowance",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { internalType: "address", name: "spender", type: "address" },
      { internalType: "uint256", name: "value", type: "uint256" },
    ],
    name: "approve",
    outputs: [{ internalType: "bool", name: "", type: "bool" }],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [{ internalType: "address", name: "account", type: "address" }],
    name: "balanceOf",
    outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { internalType: "address", name: "to", type: "address" },
      { internalType: "uint256", name: "amount", type: "uint256" },
    ],
    name: "mint",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
] as const;
