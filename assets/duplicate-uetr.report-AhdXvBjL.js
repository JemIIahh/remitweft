const a=`{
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
  "nonce": "0x7e3fec7cfa132177eaa38bb32b3cbecdbf1ea9891c5412d208c71159b6b85cb5",
  "createdAt": "2026-11-26T00:00:00.000Z",
  "batches": [
    {
      "batchId": "0xe3ce5a23e4887f142ca5517b56ebbc2734d336e8e8710f3fc8728bc42c9b1a2e",
      "msgId": "MSG-U",
      "version": "pain.001.001.09",
      "source": "sample",
      "instructions": [
        {
          "invoiceKey": "0x098edd974c56e3d0b56b1bd002e6533a1b399612878f3436435f0b6dae1a1a1d",
          "instructionHash": "0x25280a9dd43bb7e87a3d6e0ca5b2bef3823cee923c45d7b8f3cbab3da05590ed",
          "msgId": "MSG-U",
          "pmtInfId": "PMT-1",
          "endToEndId": "INV-B",
          "uetr": "0xabababababababababababababababab",
          "uetrOrigin": "file",
          "debtorWallet": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
          "creditorWallet": "0xcbabae49e915abe7449f8469b5668de4c4165e26",
          "creditorName": "Acme Supplies Ltd",
          "currency": "QUSDC",
          "amount": "50000000"
        },
        {
          "invoiceKey": "0x63213c8c18f337260482f9b01838729c9a809ec059918ad380176c21ae4f6708",
          "instructionHash": "0xadd1d014c6d47e00478e30e80853f0bee3e47958c22be65b9a2ae4a7dbc58f19",
          "msgId": "MSG-U",
          "pmtInfId": "PMT-1",
          "endToEndId": "INV-A",
          "uetr": "0xabababababababababababababababab",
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
      "txHash": "0xecc0a5f5a2fdbb948bee95ae7b5dac969ce29b906cb88d38928828b475f94aa3",
      "logIndex": 0,
      "blockNumber": 5000000,
      "blockHash": "0xd8777863dcb2a49ed76bc3c26deb0d23dc26174f0429f5ecb0a00dba77c766aa",
      "from": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
      "to": "0xcbabae49e915abe7449f8469b5668de4c4165e26",
      "value": "50000000"
    }
  ],
  "references": [],
  "allocations": []
}
`;export{a as default};
