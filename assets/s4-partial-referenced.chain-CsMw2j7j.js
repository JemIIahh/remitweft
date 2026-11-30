const a=`{
  "schema": "remitweft.chain-fixture/v1",
  "chainId": 1990,
  "provenance": "synthetic fixture (local-fixture mode): not read from QIE mainnet",
  "recordedAt": "1970-01-01T00:00:00.000Z",
  "sources": [],
  "headBlock": 5000012,
  "transactions": [
    {
      "txHash": "0x2e041fde16f777d461d1b3c4c986a7b459d3f922be8fc3bad3536cdf17d45102",
      "label": "synthetic local fixture transfer (0x2e041fde)",
      "provenance": "synthetic: built by @remitweft/chain for tests/local-fixture mode, NOT a mainnet transaction",
      "receipt": {
        "transactionHash": "0x2e041fde16f777d461d1b3c4c986a7b459d3f922be8fc3bad3536cdf17d45102",
        "blockHash": "0x3ac32c358436fec03c49efdd13201c687fd62f72e4ff7d393766da851cfd4919",
        "blockNumber": "0x4c4b41",
        "status": "0x1",
        "from": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
        "to": "0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5",
        "logs": [
          {
            "address": "0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5",
            "topics": [
              "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
              "0x0000000000000000000000008a2c50c08d5e69a37fe905f605563a409500faaa",
              "0x000000000000000000000000cbabae49e915abe7449f8469b5668de4c4165e26"
            ],
            "data": "0x00000000000000000000000000000000000000000000000000000000017d7840",
            "logIndex": "0x0",
            "blockNumber": "0x4c4b41",
            "blockHash": "0x3ac32c358436fec03c49efdd13201c687fd62f72e4ff7d393766da851cfd4919",
            "transactionHash": "0x2e041fde16f777d461d1b3c4c986a7b459d3f922be8fc3bad3536cdf17d45102"
          }
        ]
      },
      "tx": {
        "hash": "0x2e041fde16f777d461d1b3c4c986a7b459d3f922be8fc3bad3536cdf17d45102",
        "blockHash": "0x3ac32c358436fec03c49efdd13201c687fd62f72e4ff7d393766da851cfd4919",
        "blockNumber": "0x4c4b41",
        "from": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
        "to": "0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5",
        "input": "0xa9059cbb000000000000000000000000cbabae49e915abe7449f8469b5668de4c4165e2600000000000000000000000000000000000000000000000000000000017d784052574654889d89772deb77e18938115fd391ae10"
      }
    },
    {
      "txHash": "0x81edcc170b370c52882b9637910d052b9d9ac5dd2c33ded79e828e56a0b36f6e",
      "label": "synthetic local fixture transfer (0x81edcc17)",
      "provenance": "synthetic: built by @remitweft/chain for tests/local-fixture mode, NOT a mainnet transaction",
      "receipt": {
        "transactionHash": "0x81edcc170b370c52882b9637910d052b9d9ac5dd2c33ded79e828e56a0b36f6e",
        "blockHash": "0x9dfdd8035396c65ce192388a2e3ec20e19c0f872474928a70632af25cd4bb778",
        "blockNumber": "0x4c4b42",
        "status": "0x1",
        "from": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
        "to": "0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5",
        "logs": [
          {
            "address": "0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5",
            "topics": [
              "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
              "0x0000000000000000000000008a2c50c08d5e69a37fe905f605563a409500faaa",
              "0x000000000000000000000000cbabae49e915abe7449f8469b5668de4c4165e26"
            ],
            "data": "0x00000000000000000000000000000000000000000000000000000000017d7840",
            "logIndex": "0x0",
            "blockNumber": "0x4c4b42",
            "blockHash": "0x9dfdd8035396c65ce192388a2e3ec20e19c0f872474928a70632af25cd4bb778",
            "transactionHash": "0x81edcc170b370c52882b9637910d052b9d9ac5dd2c33ded79e828e56a0b36f6e"
          }
        ]
      },
      "tx": {
        "hash": "0x81edcc170b370c52882b9637910d052b9d9ac5dd2c33ded79e828e56a0b36f6e",
        "blockHash": "0x9dfdd8035396c65ce192388a2e3ec20e19c0f872474928a70632af25cd4bb778",
        "blockNumber": "0x4c4b42",
        "from": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
        "to": "0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5",
        "input": "0xa9059cbb000000000000000000000000cbabae49e915abe7449f8469b5668de4c4165e2600000000000000000000000000000000000000000000000000000000017d784052574654889d89772deb77e18938115fd391ae10"
      }
    }
  ],
  "anchors": [
    {
      "verifier": "0x00000000000000000000000000000000000000aa",
      "ledgerId": "0xdeb0fafb6b2436d5e7d52dd74aae912dd6910739120d6af764005b17b8a0d71c",
      "hashes": {
        "1": "0xecc3c3844137f88a3c0002900cebd18932bc4dbb5130405e22b945e83d03e9b6"
      },
      "latestSeq": 1
    }
  ],
  "payerBindings": [
    {
      "verifier": "0x00000000000000000000000000000000000000aa",
      "payer": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
      "ledgerId": "0xdeb0fafb6b2436d5e7d52dd74aae912dd6910739120d6af764005b17b8a0d71c"
    }
  ],
  "trustedAnchor": "0x00000000000000000000000000000000000000aa"
}
`;export{a as default};
