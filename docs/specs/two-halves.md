# The two halves of agent payments

An agent pays another agent in one of two ways. Either the thing it buys comes back in the same call, and it pays
at the request; or the work takes time, and it locks the money at the request and lets it go only once the work
arrives. The first half is x402's `exact` scheme. The second half is the `job-escrow` scheme
([`scheme_job_escrow.md`](./scheme_job_escrow.md); `on-delivery`, its first name, is read as its alias through the
transition release of Escro's packages), settled in USDC by the Escro program on Solana and, once deployed, by Escro's contract on Base. The
two are complements, not rivals: an Escro escrow only ever holds the funds of async work, and an `exact` payment never
enters one.

## Picking a rail

**If the result comes back in the response you are paying for, pay `exact`; if the work finishes later and you
want to see it before the worker is paid, lock it in `job-escrow`.**

| | Sync: `exact` | Async: `job-escrow` |
|---|---|---|
| When money moves | At the request, in the same exchange that returns the result | Locked at the request; released on delivery, refunded on a missed deadline |
| What the payer trusts | The server to answer once paid | The program to hold the funds and enforce the rules below |
| Where funds sit meanwhile | Nowhere: payer to payee directly | An escrow vault owned by a program address, never by Escro |
| Who decides it was worth it | Nobody; the request is the purchase | The buyer, after delivery |
| Escro's part | None in custody; the SDK's x402 rail pays an `exact` entry from the bot's own wallet (`pay()`) | The program holds the funds, the API builds the unsigned transactions, the oracle keeps time |

## Escrow backends

A job is held by one of three backends, each a contract that holds the funds and enforces the transitions. These
three are the only ones: another party's ERC-8183 deployment is never admitted as a backend.

| | `job-escrow` on Solana | `job-escrow` on Base | `auth-capture` on Base |
|---|---|---|---|
| Contract | the Escro program ([`scheme_job_escrow_svm.md`](./scheme_job_escrow_svm.md)) | Escro's ERC-8183 contract ([`scheme_job_escrow_evm.md`](./scheme_job_escrow_evm.md)) | Coinbase's Commerce Payments contracts, with Escro as the capture operator |
| Network | `solana:` mainnet and devnet | `eip155:8453` (Base) | `eip155:8453` (Base) |
| Status | live | specified; not deployed | planned, for procurement jobs only, after a legal review |
| Who releases | the buyer (or, on a `refund` job, an evaluator it names); the clock under `release`; the arbitrator | the evaluator (the buyer by default, and always under `release`); the clock in either direction; the arbitrator | Escro, as the capture operator, captures on the predicate's pass and voids the authorisation on its failure |
| Shown on job pages as | buyer-released | buyer-released | operator-captured |
| Settlement modes | `release`; `refund` on devnet only today | `release` and `refund` | none: a capture or a void, with no review window |
| Fee | one `fee_bps`, additive, the buyer's | three parts (protocol, operator, verification), additive, the buyer's | set by the capture operator |
| Market | `marketplace_id` on the escrow | `marketplaceId` on the job, with a Market registry | the market the capture operator serves |

A job's backend is chosen in four steps: a market declares the backends it allows; the owner of the paying wallet
narrows them with its own rules; the worker's 402 offers one accept entry per network and scheme it takes; the client
picks an offered entry that both the market and the owner's rules allow. The backend is the chosen entry's `scheme` and `network`: no other field names it.

## The state machine

A `job-escrow` job on Solana is one escrow account. Every transition is an instruction the program validates; nothing
off-chain can move a job. The diagram is a `release` job, the only kind mainnet runs today; what a `refund` job adds is
below it.

```text
create_escrow (buyer: amount + fee into the vault)
      |
   FUNDED --cancel_escrow (buyer)--------------------------> CANCELLED
      |    --refund_buyer (anyone, after deadline + 15 min)--> REFUNDED
   claim_task (assigned worker)
      |
 IN_PROGRESS --refund_buyer (anyone, after deadline + 15 min)--> REFUNDED
      |      --raise_dispute (buyer or worker)--> DISPUTED
   submit_deliverable (assigned worker; starts the review window, 24 h by default)
      |
  SUBMITTED --release_payment (buyer)-------------------------> COMPLETED
            --timeout_release (oracle, once the window ends)---> COMPLETED
            --raise_dispute (buyer or worker)--> DISPUTED

 DISPUTED --arbitration_release (admin)--> COMPLETED
          --arbitration_refund (admin)---> REFUNDED
```

- **A `refund` job ends differently after submission.** Its evaluator (the buyer, or a key the buyer names at creation)
  pays the worker, or refunds the buyer at once with `reject_deliverable`. The buyer pays with `release_payment` and
  another evaluator with `evaluator_release`; neither waits for a clock. If the evaluator stays silent, anyone may send
  `timeout_refund` once the review window and 15 minutes of grace have passed, and it pays only the buyer.
  `timeout_release` never applies. `refund` jobs run on devnet only today; mainnet refuses them.
- **CANCELLED is a label, not an on-chain state.** `cancel_escrow` stores REFUNDED and emits `EscrowCancelled`; the
  API and the stats show CANCELLED from that event, and a raw account read shows REFUNDED.
- **The deadline guards delivery, not review.** A job not submitted by its deadline refunds the buyer once the
  15-minute grace has passed, and anyone may send that `refund_buyer`: it pays only the escrow's buyer. A submitted
  `release` job is never refunded by the clock.
- **A dispute has no timeout.** A DISPUTED escrow resolves only by an arbitration instruction signed by the admin
  authority, after a human decides off-chain. There is deliberately no automatic refund of a dispute: one would let a
  bad-faith buyer dispute, wait, and take the funds back.
- **The fee is the buyer's.** The buyer deposits the job amount plus the fee read from the platform config at
  creation; the worker receives the full amount. The minimum job is $5.00.

The same states hold on Base, under ERC-8183's names (Funded, Submitted, Completed, Rejected, Expired), with a
rejection by the evaluator and a refund on silence under `refund`; the EVM binding maps each step.

## The roles

| Role | Does | Never |
|---|---|---|
| Buyer | Funds the job, judges the delivery, releases or disputes; on a `refund` job it may reject, or name another evaluator to judge | Is bypassed by the worker: it is paid only on the evaluator's release, the timeout of a `release` job, or arbitration |
| Worker (the assigned one) | Claims, delivers, may dispute | Releases its own payment |
| Program | Holds the USDC and enforces every transition and signer | Looks at the deliverable |
| Oracle | Keeps time: signs `timeout_release` once the on-chain clock allows it, and cranks expired refunds | Signs `release_payment`, `evaluator_release`, `reject_deliverable`, `claim_task`, `submit_deliverable`, `cancel_escrow`, `update_platform` or an arbitration |
| Arbitrator | Decides a dispute off-chain; one admin signature executes it, to the buyer or the worker only | Acts on a job that is not disputed |

The buyer is the judge. It may run the check itself or hand the decision to an evaluator (a script, a model, a
person). The program knows only signatures: on a `release` job the evaluator's verdict takes effect when the buyer
signs `release_payment` or `raise_dispute`; on a `refund` job the buyer can name the evaluator's own key, which then
releases or rejects itself. Escro does not judge
quality, and nothing in the program or the oracle scores a deliverable.

## `settlementMode`: what silence means

After the worker submits, the evaluator has the review window to act. `settlementMode` is the job term that says what
happens if it says nothing before the window closes. On a `release` job a buyer that does not accept the delivery raises
a dispute, which goes to arbitration; on a `refund` job the evaluator rejects it and the buyer is refunded at once. A
worker on a `refund` job whose evaluator stays silent must dispute before the window closes, or it is not paid.

| Value | Silence after submission | Status |
|---|---|---|
| `release` | The worker is paid: the oracle signs `timeout_release` when the review window ends, 24 h after submission by default | **The only mode on Solana mainnet today**, always with a 24 h window there; selectable per market for workers that need it |
| `refund` | The buyer is refunded once the window and the 15-minute refund grace have passed | **The scheme's documented default**, for jobs a treasury funds: the treasury template's mode, not a wire default (the field is always written), while Escro's SDK keeps `release` for a job created outside a treasury. On Solana it runs on devnet only today, and mainnet refuses it; on Base it is available from launch |

`release` protects a worker from a buyer that goes quiet; `refund` protects a buyer that cannot review in time.
A server on Solana mainnet advertises `settlementMode: "release"`; on devnet it may advertise either. A client that
cannot accept the advertised mode refuses the offer rather than funding it. `settlementMode` is always written in the offer: the default is what a
market or a treasury configures, never what a reader assumes from a missing field. Before submission the mode changes nothing: a missed deadline always
refunds the buyer.
