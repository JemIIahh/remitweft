const a=`{
  "schema": "remitweft.chain-fixture/v1",
  "chainId": 1990,
  "provenance": "synthetic fixture (local-fixture mode): not read from QIE mainnet",
  "recordedAt": "1970-01-01T00:00:00.000Z",
  "sources": [],
  "headBlock": 5000010,
  "transactions": [
    {
      "txHash": "0xc792053bf79983368e2d149a81ee34eb559636004ff3b4da7fdbda791e4287b0",
      "label": "synthetic local fixture transfer (0xc792053b)",
      "provenance": "synthetic: built by @remitweft/chain for tests/local-fixture mode, NOT a mainnet transaction",
      "receipt": {
        "transactionHash": "0xc792053bf79983368e2d149a81ee34eb559636004ff3b4da7fdbda791e4287b0",
        "blockHash": "0xd8777863dcb2a49ed76bc3c26deb0d23dc26174f0429f5ecb0a00dba77c766aa",
        "blockNumber": "0x4c4b40",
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
            "data": "0x0000000000000000000000000000000000000000000000000000000002faf080",
            "logIndex": "0x0",
            "blockNumber": "0x4c4b40",
            "blockHash": "0xd8777863dcb2a49ed76bc3c26deb0d23dc26174f0429f5ecb0a00dba77c766aa",
            "transactionHash": "0xc792053bf79983368e2d149a81ee34eb559636004ff3b4da7fdbda791e4287b0"
          }
        ]
      },
      "tx": {
        "hash": "0xc792053bf79983368e2d149a81ee34eb559636004ff3b4da7fdbda791e4287b0",
        "blockHash": "0xd8777863dcb2a49ed76bc3c26deb0d23dc26174f0429f5ecb0a00dba77c766aa",
        "blockNumber": "0x4c4b40",
        "from": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
        "to": "0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5",
        "input": "0xa9059cbb000000000000000000000000cbabae49e915abe7449f8469b5668de4c4165e260000000000000000000000000000000000000000000000000000000002faf080"
      }
    }
  ],
  "anchors": [
    {
      "verifier": "0x00000000000000000000000000000000000000aa",
      "ledgerId": "0xdeb0fafb6b2436d5e7d52dd74aae912dd6910739120d6af764005b17b8a0d71c",
      "hashes": {
        "1": "0x056fb1713445e8362659f729c5645eaab2004b5c8a2329798ffefd84e8836e61",
        "2": "0x2d0f3f26d2da396e5ea892af1d8057d889838492a36caf5e4dace76f5de2db59"
      },
      "latestSeq": 2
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
