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
  "nonce": "0xa6f7829bd7ae6237d6b064d8e3837fb3c99ff53882ff92e1dceece9dbf2d9795",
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
      "txHash": "0x2e041fde16f777d461d1b3c4c986a7b459d3f922be8fc3bad3536cdf17d45102",
      "logIndex": 0,
      "blockNumber": 5000001,
      "blockHash": "0x3ac32c358436fec03c49efdd13201c687fd62f72e4ff7d393766da851cfd4919",
      "from": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
      "to": "0xcbabae49e915abe7449f8469b5668de4c4165e26",
      "value": "25000000",
      "refSuffix": "0x52574654889d89772deb77e18938115fd391ae10"
    },
    {
      "chainId": 1990,
      "token": "0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5",
      "txHash": "0x81edcc170b370c52882b9637910d052b9d9ac5dd2c33ded79e828e56a0b36f6e",
      "logIndex": 0,
      "blockNumber": 5000002,
      "blockHash": "0x9dfdd8035396c65ce192388a2e3ec20e19c0f872474928a70632af25cd4bb778",
      "from": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
      "to": "0xcbabae49e915abe7449f8469b5668de4c4165e26",
      "value": "25000000",
      "refSuffix": "0x52574654889d89772deb77e18938115fd391ae10"
    }
  ],
  "references": [
    {
      "invoiceKey": "0x21670646dcdb73e1a4bf211de6f73d6ebc973bc8a2d06f64e8f643d08aa989ac",
      "txHash": "0x2e041fde16f777d461d1b3c4c986a7b459d3f922be8fc3bad3536cdf17d45102",
      "logIndex": 0,
      "amount": "25000000"
    },
    {
      "invoiceKey": "0x21670646dcdb73e1a4bf211de6f73d6ebc973bc8a2d06f64e8f643d08aa989ac",
      "txHash": "0x81edcc170b370c52882b9637910d052b9d9ac5dd2c33ded79e828e56a0b36f6e",
      "logIndex": 0,
      "amount": "25000000"
    }
  ],
  "allocations": []
}
`;export{e as default};
