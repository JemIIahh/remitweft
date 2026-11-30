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
  "nonce": "0x61964d2740689d41fa76b2e59ce3273e52d871684a385d4915f2708053b17f1b",
  "createdAt": "2026-11-26T00:00:00.000Z",
  "batches": [
    {
      "batchId": "0xa68c8f4278c4ad8786d2e0d2a24e69ba2d51d85e7c4b2dd40a78ee876fa28d0c",
      "msgId": "MSG-S6",
      "version": "pain.001.001.09",
      "source": "sample",
      "instructions": [
        {
          "invoiceKey": "0x6f4c8b7cf52e07db6960423a7f62ba03251587100084b6e14ce534c61df15cdf",
          "instructionHash": "0x2ba93c17a5fa67cb9ade6554e45f8cc84db6900ce253d31ea7ff4ad4dd6e7285",
          "msgId": "MSG-S6",
          "pmtInfId": "PMT-1",
          "endToEndId": "INV-A",
          "uetr": "0xb413d9c5d25002a7b91e47f88a90ec76",
          "uetrOrigin": "file",
          "debtorWallet": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
          "creditorWallet": "0xcbabae49e915abe7449f8469b5668de4c4165e26",
          "creditorName": "Acme Supplies Ltd",
          "currency": "QUSDC",
          "amount": "50000000"
        },
        {
          "invoiceKey": "0x7219c4c922e913b603225ef01b8b94eb900f23d4cc61f5302c4f8eebffc5ca3a",
          "instructionHash": "0x08cca83d2fca51dd0592cb0df20ab887f750be67a02a4a7f48e7e7a8b88853c0",
          "msgId": "MSG-S6",
          "pmtInfId": "PMT-1",
          "endToEndId": "INV-C",
          "uetr": "0xc1d700423aecbadf93deb7554df79dd6",
          "uetrOrigin": "file",
          "debtorWallet": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
          "creditorWallet": "0xcbabae49e915abe7449f8469b5668de4c4165e26",
          "creditorName": "Acme Supplies Ltd",
          "currency": "QUSDC",
          "amount": "50000000"
        },
        {
          "invoiceKey": "0xe836ee82e59e562c34300be444fe5294e6de2055ccbe4c2a74d22cb33a03a46c",
          "instructionHash": "0xd91c17dd6d5cd557fc145535d8cc832db60eedcc69d537d9b0efb9973ec22121",
          "msgId": "MSG-S6",
          "pmtInfId": "PMT-1",
          "endToEndId": "INV-B",
          "uetr": "0x808d1c5863c78c425abd8ead86919759",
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
      "txHash": "0x9c219b576b62bf9d614b62642f46702599042754a5e376bff6426ff98f39ded4",
      "logIndex": 0,
      "blockNumber": 5000001,
      "blockHash": "0x3ac32c358436fec03c49efdd13201c687fd62f72e4ff7d393766da851cfd4919",
      "from": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
      "to": "0xcbabae49e915abe7449f8469b5668de4c4165e26",
      "value": "50000000"
    },
    {
      "chainId": 1990,
      "token": "0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5",
      "txHash": "0xcfccbf88fcb5d18a143c362a65c53a604785c3e992ca226cb16a236c5505e577",
      "logIndex": 0,
      "blockNumber": 5000002,
      "blockHash": "0x9dfdd8035396c65ce192388a2e3ec20e19c0f872474928a70632af25cd4bb778",
      "from": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
      "to": "0xcbabae49e915abe7449f8469b5668de4c4165e26",
      "value": "50000000"
    },
    {
      "chainId": 1990,
      "token": "0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5",
      "txHash": "0x99373e4d4d847d767654270de2fd1bce6c1d63d5945a876e1ca186aea723e400",
      "logIndex": 0,
      "blockNumber": 5000003,
      "blockHash": "0x05601fe8467d704af67f5db86fec831a89fa426e58dba41847e861bf22c7d8c9",
      "from": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
      "to": "0xcbabae49e915abe7449f8469b5668de4c4165e26",
      "value": "50000000",
      "refSuffix": "0x52574654c1d700423aecbadf93deb7554df79dd6"
    },
    {
      "chainId": 1990,
      "token": "0x3f43da82ec9a4f5285f10faf1f26eca7319e5da5",
      "txHash": "0x6beb54d59acb24a36d0cb21fcad37485b58dfeecefcc444b2d05da524fac4de1",
      "logIndex": 0,
      "blockNumber": 5000004,
      "blockHash": "0xdd429c1207b166cafaf907237a4694e50cfcb48b88591a7173c556e2222294c1",
      "from": "0x8a2c50c08d5e69a37fe905f605563a409500faaa",
      "to": "0xcbabae49e915abe7449f8469b5668de4c4165e26",
      "value": "20000000"
    }
  ],
  "references": [
    {
      "invoiceKey": "0x7219c4c922e913b603225ef01b8b94eb900f23d4cc61f5302c4f8eebffc5ca3a",
      "txHash": "0x99373e4d4d847d767654270de2fd1bce6c1d63d5945a876e1ca186aea723e400",
      "logIndex": 0,
      "amount": "50000000"
    }
  ],
  "allocations": [
    {
      "invoiceKey": "0x6f4c8b7cf52e07db6960423a7f62ba03251587100084b6e14ce534c61df15cdf",
      "instructionHash": "0x2ba93c17a5fa67cb9ade6554e45f8cc84db6900ce253d31ea7ff4ad4dd6e7285",
      "txHash": "0x9c219b576b62bf9d614b62642f46702599042754a5e376bff6426ff98f39ded4",
      "logIndex": 0,
      "amount": "50000000",
      "basis": "treasury-decision",
      "signer": "0xbfa1c2675cfe848c33464d76f8f715462ec85620",
      "signature": "0x37b5d0322adb9019cf669b8b1fd590102d1b54ab2b05899e7f3b16ef220aa3a66a0eb021eb59da858d7be1648743a1c14cf6e28e96bb827ade169a00515981fb1c",
      "digest": "0x1be534b72b979c19268f97a733109f62809938d317b19e7abbf6c825c94cfbe9"
    },
    {
      "invoiceKey": "0xe836ee82e59e562c34300be444fe5294e6de2055ccbe4c2a74d22cb33a03a46c",
      "instructionHash": "0xd91c17dd6d5cd557fc145535d8cc832db60eedcc69d537d9b0efb9973ec22121",
      "txHash": "0xcfccbf88fcb5d18a143c362a65c53a604785c3e992ca226cb16a236c5505e577",
      "logIndex": 0,
      "amount": "30000000",
      "basis": "treasury-decision",
      "signer": "0xbfa1c2675cfe848c33464d76f8f715462ec85620",
      "signature": "0xba9ef15cb537c04baaa0f35d62211a808f74cd63221db75acc7ce67b0eb299337f01fc78d60136208e2aeacfa7361a425852b02f8095e76ba23fe195a54cde351c",
      "digest": "0xfd7586a54058ae7b543f31523d8b73097b407132f5ea0a276f357e4753bbf7b0"
    },
    {
      "invoiceKey": "0xe836ee82e59e562c34300be444fe5294e6de2055ccbe4c2a74d22cb33a03a46c",
      "instructionHash": "0xd91c17dd6d5cd557fc145535d8cc832db60eedcc69d537d9b0efb9973ec22121",
      "txHash": "0x6beb54d59acb24a36d0cb21fcad37485b58dfeecefcc444b2d05da524fac4de1",
      "logIndex": 0,
      "amount": "20000000",
      "basis": "treasury-decision",
      "signer": "0xbfa1c2675cfe848c33464d76f8f715462ec85620",
      "signature": "0xccc7aeec71e4e1f4c73689133306891fee0c2e64989b7b4458aa96a701679b2f0f9f33726418cabd76fb48056b74020dd83a4b8ef1e9fe4e4cbe227171b860361b",
      "digest": "0x4d0c6e24f8cb08ff0e08fe70efbbd76ae6ab881267a117660e7a29645332c06c"
    }
  ]
}
`;export{e as default};
