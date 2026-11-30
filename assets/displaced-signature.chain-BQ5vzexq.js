const a=`{
  "schema": "remitweft.chain-fixture/v1",
  "chainId": 1990,
  "provenance": "synthetic fixture (local-fixture mode): not read from QIE mainnet",
  "recordedAt": "1970-01-01T00:00:00.000Z",
  "sources": [],
  "headBlock": 5000010,
  "transactions": [
    {
      "txHash": "0x0b9768000f1a6169dc10f8eaaa086c8c37fd72e24a3519eeafe8e2cc5098a0e0",
      "label": "synthetic local fixture transfer (0x0b976800)",
      "provenance": "synthetic: built by @remitweft/chain for tests/local-fixture mode, NOT a mainnet transaction",
      "receipt": {
        "transactionHash": "0x0b9768000f1a6169dc10f8eaaa086c8c37fd72e24a3519eeafe8e2cc5098a0e0",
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
            "transactionHash": "0x0b9768000f1a6169dc10f8eaaa086c8c37fd72e24a3519eeafe8e2cc5098a0e0"
          }
        ]
      },
      "tx": {
        "hash": "0x0b9768000f1a6169dc10f8eaaa086c8c37fd72e24a3519eeafe8e2cc5098a0e0",
        "blockHash": "0xd8777863dcb2a49ed76bc3c26deb0d23dc26174f0429f5ecb0a00dba77c766aa",
        "blockNumber": "0x4c4b40",
        "from": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
        "to": "0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5",
        "input": "0xa9059cbb000000000000000000000000cbabae49e915abe7449f8469b5668de4c4165e260000000000000000000000000000000000000000000000000000000002faf0805257465438646e1966211b3b1f45bbec0c8589ec"
      }
    }
  ],
  "anchors": [
    {
      "verifier": "0x00000000000000000000000000000000000000aa",
      "ledgerId": "0xdeb0fafb6b2436d5e7d52dd74aae912dd6910739120d6af764005b17b8a0d71c",
      "hashes": {
        "1": "0x13e4e10d0470b954c5b3c416353bdbf46c74d8cc83dc3f1182dab149856cca55"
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
