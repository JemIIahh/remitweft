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
  "nonce": "0x5aac41f9baac313a6c998fa1a8c31d7c540fbfa6337d9aab48aa3de1aca93723",
  "createdAt": "2026-11-26T00:00:00.000Z",
  "batches": [
    {
      "batchId": "0x4031a299c06e89a573448b15d942713e934bd31e10433e42510f54d2b1217770",
      "msgId": "MSG-S",
      "version": "pain.001.001.09",
      "source": "sample",
      "instructions": [
        {
          "invoiceKey": "0x21670646dcdb73e1a4bf211de6f73d6ebc973bc8a2d06f64e8f643d08aa989ac",
          "instructionHash": "0x5b2dd71a548c58ec42d7619b45ab9a90990a905c54f0090fef96b02d6a9299ec",
          "msgId": "MSG-S",
          "pmtInfId": "PMT-1",
          "endToEndId": "INV-A",
          "uetr": "0x889d89772deb77e18938115fd391ae10",
          "uetrOrigin": "file",
          "debtorWallet": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
          "creditorWallet": "0xcbabae49e915abe7449f8469b5668de4c4165e26",
          "creditorName": "Acme Supplies Ltd",
          "currency": "QUSDC",
          "amount": "50000000"
        },
        {
          "invoiceKey": "0xf73919c9e62bcb1fd418b78ba31a2e0d96530c599d5daaff0e424aa9f5f9d56d",
          "instructionHash": "0xde48a24c58cf3e2abc732005431592b44e303e2fadd681d1eaf6f9206e0b2e9f",
          "msgId": "MSG-S",
          "pmtInfId": "PMT-1",
          "endToEndId": "INV-B",
          "uetr": "0xfcac667f3a2dd4817bcee1d9488003aa",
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
      "txHash": "0xc792053bf79983368e2d149a81ee34eb559636004ff3b4da7fdbda791e4287b0",
      "logIndex": 0,
      "blockNumber": 5000000,
      "blockHash": "0xd8777863dcb2a49ed76bc3c26deb0d23dc26174f0429f5ecb0a00dba77c766aa",
      "from": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
      "to": "0xcbabae49e915abe7449f8469b5668de4c4165e26",
      "value": "50000000"
    }
  ],
  "references": [],
  "allocations": [
    {
      "invoiceKey": "0x21670646dcdb73e1a4bf211de6f73d6ebc973bc8a2d06f64e8f643d08aa989ac",
      "instructionHash": "0x5b2dd71a548c58ec42d7619b45ab9a90990a905c54f0090fef96b02d6a9299ec",
      "txHash": "0xc792053bf79983368e2d149a81ee34eb559636004ff3b4da7fdbda791e4287b0",
      "logIndex": 0,
      "amount": "50000000",
      "basis": "treasury-decision",
      "signer": "0xbfa1c2675cfe848c33464d76f8f715462ec85620",
      "signature": "0x5987d05f41f994736893bfa83cddf69cd60f7583d7b134fd09032845bea36b0020c8ccebdd7cc6f87b8fa1ded2b7e23f6c36914a5c74dacdf377744f426b6cc01c",
      "digest": "0x08013d385d56b961752855af7a702061941a92ae3147be83a9cfeba0b2e63ef2"
    },
    {
      "invoiceKey": "0xf73919c9e62bcb1fd418b78ba31a2e0d96530c599d5daaff0e424aa9f5f9d56d",
      "instructionHash": "0xde48a24c58cf3e2abc732005431592b44e303e2fadd681d1eaf6f9206e0b2e9f",
      "txHash": "0xc792053bf79983368e2d149a81ee34eb559636004ff3b4da7fdbda791e4287b0",
      "logIndex": 0,
      "amount": "50000000",
      "basis": "treasury-decision",
      "signer": "0xbfa1c2675cfe848c33464d76f8f715462ec85620",
      "signature": "0x7646aa514d9ffeba015bcb3e6894d2bd760cc9d6a646fa9bdd3c1874435b66e3318ce645838694fdd8be4ae53748f6472fe41cdd2319456ba996378bd777d00d1c",
      "digest": "0xa3cf5d08f7d279247a4a309cf005ab1e17c89ad1a4c38d118258752e5f152b29"
    }
  ]
}
`;export{e as default};
