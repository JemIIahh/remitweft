const e=`{
  "schema": "remitweft.report/v1",
  "mode": "local-fixture",
  "chainId": 1990,
  "token": "0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5",
  "verifier": "0x00000000000000000000000000000000000000aa",
  "ledger": {
    "id": "0xdeb0fafb6b2436d5e7d52dd74aae912dd6910739120d6af764005b17b8a0d71c",
    "owner": "0xbfa1c2675cfe848c33464d76f8f715462ec85620",
    "salt": "0x0c8bf0856c035ce6c0f2bbcbbbacc1de56cefd00b0145af56fa70d9a92d635cd",
    "payers": [
      "0x8a2c50c08d5e69a37fe905f605563a409500faaa"
    ],
    "signers": [
      "0xbfa1c2675cfe848c33464d76f8f715462ec85620"
    ]
  },
  "seq": 1,
  "prevReportHash": null,
  "nonce": "0x15e7901c0af65392d4521c8460ddba4e56edc622957937b24e48bd32e869bb9e",
  "createdAt": "2026-11-26T00:00:00.000Z",
  "batches": [
    {
      "batchId": "0x549461140ad1310e6e367c547aba293723d2cdf2ab3848418f598f53065a3ba5",
      "msgId": "MSG-D",
      "version": "pain.001.001.09",
      "source": "sample",
      "instructions": [
        {
          "invoiceKey": "0x022ddd94572dd3e7b5c347c941473fa9069801d22b3690d66ba016577b1621d4",
          "instructionHash": "0xaf77e731b6adc17dd75d8684fe4a680d9922c289aa1b91ff3f4b1980c976b078",
          "msgId": "MSG-D",
          "pmtInfId": "PMT-1",
          "endToEndId": "INV-SIGNED",
          "uetr": "0x2eed97983e5cf12bff9905d89aecc7b1",
          "uetrOrigin": "file",
          "debtorWallet": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
          "creditorWallet": "0xcbabae49e915abe7449f8469b5668de4c4165e26",
          "creditorName": "Acme Supplies Ltd",
          "currency": "QUSDC",
          "amount": "50000000"
        },
        {
          "invoiceKey": "0x43fa50e7080d68f473295ada89b064f0e4bccfd79e06591d4a158c9c1db290fe",
          "instructionHash": "0x7517eefdef2fc06b8123988eeb1b2d311e8ba49925dd57bcd9435dec43312bd7",
          "msgId": "MSG-D",
          "pmtInfId": "PMT-1",
          "endToEndId": "INV-REF",
          "uetr": "0x38646e1966211b3b1f45bbec0c8589ec",
          "uetrOrigin": "file",
          "debtorWallet": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
          "creditorWallet": "0xcbabae49e915abe7449f8469b5668de4c4165e26",
          "creditorName": "Acme Supplies Ltd",
          "currency": "QUSDC",
          "amount": "50000000"
        }
      ]
    }
  ],
  "events": [
    {
      "chainId": 1990,
      "token": "0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5",
      "txHash": "0x0b9768000f1a6169dc10f8eaaa086c8c37fd72e24a3519eeafe8e2cc5098a0e0",
      "logIndex": 0,
      "blockNumber": 5000000,
      "blockHash": "0xd8777863dcb2a49ed76bc3c26deb0d23dc26174f0429f5ecb0a00dba77c766aa",
      "from": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
      "to": "0xcbabae49e915abe7449f8469b5668de4c4165e26",
      "value": "50000000",
      "refSuffix": "0x5257465438646e1966211b3b1f45bbec0c8589ec"
    }
  ],
  "references": [
    {
      "invoiceKey": "0x43fa50e7080d68f473295ada89b064f0e4bccfd79e06591d4a158c9c1db290fe",
      "txHash": "0x0b9768000f1a6169dc10f8eaaa086c8c37fd72e24a3519eeafe8e2cc5098a0e0",
      "logIndex": 0,
      "amount": "50000000"
    }
  ],
  "allocations": [
    {
      "invoiceKey": "0x022ddd94572dd3e7b5c347c941473fa9069801d22b3690d66ba016577b1621d4",
      "instructionHash": "0xaf77e731b6adc17dd75d8684fe4a680d9922c289aa1b91ff3f4b1980c976b078",
      "txHash": "0x0b9768000f1a6169dc10f8eaaa086c8c37fd72e24a3519eeafe8e2cc5098a0e0",
      "logIndex": 0,
      "amount": "50000000",
      "basis": "treasury-decision",
      "signer": "0xbfa1c2675cfe848c33464d76f8f715462ec85620",
      "signature": "0x42dfb001b62b1c0f22be2eb1629d32903aa803e56289eaa89d12e4a20f5ce97b645c529fb2f60e5eeb33b29d8f9ae7c226037f8c30baf219b2453aa11f00b1d01c",
      "digest": "0x73e1d0839206c354bee46a1176d80f7127ac6b84244ed34c8b2c6879a1946dd0"
    }
  ]
}
`;export{e as default};
