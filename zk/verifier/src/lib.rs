#![no_std]
use soroban_sdk::{contract, contractimpl, Address, BytesN, Env, String, Vec};

mod groth16;
// ShieldedPool spike (#62) — gated behind the `pool` feature so the production
// Groth16Verifier wasm is unchanged. See Cargo.toml. On-chain MiMC was measured
// to exceed Soroban's tx budget; this is a tested reference, not the shipping
// pool (which should use Approach C — off-chain tree — or fewer MiMC rounds).
#[cfg(feature = "pool")]
mod mimc;
#[cfg(feature = "pool")]
mod mimc_constants;
#[cfg(feature = "pool")]
mod pool;
#[cfg(all(test, feature = "pool"))]
mod withdraw_fixture;

#[contract]
pub struct Groth16Verifier;

#[contractimpl]
impl Groth16Verifier {
    /// Record a shielded-transfer intent as a contract event.
    ///
    /// This is a COMMITMENT RECORDER, not a privacy pool: no tokens move and
    /// no note/nullifier state is kept (that remains future work). It anchors
    /// the payment's commitment on-chain so the off-chain watcher can confirm
    /// the intent by contract event.
    ///
    /// `sender` must authorize the call (`require_auth`), so only the account
    /// that records the intent can record it (#285). The contract accepts any
    /// sender address; which account the app uses is an app-side choice.
    ///
    /// Event shape (what `watch-onchain` filters on):
    ///   topics = (intent_id,)            — the reconciliation join key (unchanged)
    ///   data   = (sender, commitment)    — who recorded it + the payment's proofHash
    /// Contracts deployed before #285 published `data = commitment` alone; the
    /// app's event decoder accepts both shapes.
    pub fn shielded_transfer(
        env: Env,
        sender: Address,
        intent_id: String,
        amount: String,
        source_asset: String,
        commitment: String,
    ) {
        sender.require_auth();
        // amount/source_asset stay out of the event payload; they are already
        // visible as call arguments in the tx envelope and add nothing to the
        // join. The event carries only join key, sender and commitment.
        let _ = (&amount, &source_asset);
        env.events().publish((intent_id,), (sender, commitment));
    }

    /// Generic Groth16 verification over BLS12-381 using Soroban host pairings.
    ///
    /// `neg_a` is the NEGATION of proof.A (the caller pre-negates so the contract
    /// performs a single multi-pairing check). Public-input scalars are 32-byte
    /// big-endian, each < r. Returns true iff the proof verifies.
    ///
    /// Check: e(-A, B) * e(alpha, beta) * e(vk_x, gamma) * e(C, delta) == 1,
    /// where vk_x = IC[0] + sum_i pub_i * IC[i+1].
    #[allow(clippy::too_many_arguments)]
    pub fn verify(
        env: Env,
        vk_alpha: BytesN<96>,
        vk_beta: BytesN<192>,
        vk_gamma: BytesN<192>,
        vk_delta: BytesN<192>,
        vk_ic: Vec<BytesN<96>>,
        neg_a: BytesN<96>,
        b: BytesN<192>,
        c: BytesN<96>,
        pub_signals: Vec<BytesN<32>>,
    ) -> bool {
        // Delegates to the shared verifier (crate::groth16), reused by ShieldedPool.
        crate::groth16::verify(
            &env, &vk_alpha, &vk_beta, &vk_gamma, &vk_delta, &vk_ic, &neg_a, &b, &c, &pub_signals,
        )
    }
}

#[cfg(test)]
mod test {
    extern crate std;
    use super::*;
    use soroban_sdk::testutils::{Address as _, AuthorizedFunction, AuthorizedInvocation, Events, MockAuth, MockAuthInvoke};
    use soroban_sdk::{vec, Env, IntoVal, String};

    struct Args {
        intent: String,
        amount: String,
        asset: String,
        commitment: String,
    }

    fn setup() -> (Env, Address, Args) {
        let env = Env::default();
        let contract_id = env.register(Groth16Verifier, ());
        let args = Args {
            intent: String::from_str(&env, "intent_abc123"),
            amount: String::from_str(&env, "1200.00"),
            asset: String::from_str(&env, "USDC"),
            commitment: String::from_str(&env, "0xdeadbeef"),
        };
        (env, contract_id, args)
    }

    #[test]
    fn authorized_sender_records_intent_with_sender_and_commitment() {
        let (env, contract_id, a) = setup();
        let client = Groth16VerifierClient::new(&env, &contract_id);
        let sender = Address::generate(&env);
        env.mock_all_auths();

        client.shielded_transfer(&sender, &a.intent, &a.amount, &a.asset, &a.commitment);

        // The sender's authorization was required for exactly this call.
        assert_eq!(
            env.auths(),
            std::vec![(
                sender.clone(),
                AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        contract_id.clone(),
                        soroban_sdk::Symbol::new(&env, "shielded_transfer"),
                        (sender.clone(), a.intent.clone(), a.amount.clone(), a.asset.clone(), a.commitment.clone())
                            .into_val(&env),
                    )),
                    sub_invocations: std::vec![],
                }
            )]
        );
        // Topic stays (intent_id,) so the watcher's filter is unchanged.
        assert_eq!(
            env.events().all(),
            vec![
                &env,
                (
                    contract_id,
                    (a.intent,).into_val(&env),
                    (sender, a.commitment).into_val(&env)
                ),
            ]
        );
    }

    #[test]
    fn call_without_sender_authorization_is_refused() {
        let (env, contract_id, a) = setup();
        let client = Groth16VerifierClient::new(&env, &contract_id);
        let sender = Address::generate(&env);

        // No auth mocked: require_auth must fail and nothing is recorded.
        let res = client.try_shielded_transfer(&sender, &a.intent, &a.amount, &a.asset, &a.commitment);
        assert!(res.is_err());
        assert_eq!(env.events().all().len(), 0);
    }

    #[test]
    fn authorization_from_a_different_account_is_refused() {
        let (env, contract_id, a) = setup();
        let client = Groth16VerifierClient::new(&env, &contract_id);
        let sender = Address::generate(&env);
        let other = Address::generate(&env);

        // `other` signs for this exact invocation, but the contract asks `sender`.
        env.mock_auths(&[MockAuth {
            address: &other,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "shielded_transfer",
                args: (sender.clone(), a.intent.clone(), a.amount.clone(), a.asset.clone(), a.commitment.clone())
                    .into_val(&env),
                sub_invokes: &[],
            },
        }]);
        let res = client.try_shielded_transfer(&sender, &a.intent, &a.amount, &a.asset, &a.commitment);
        assert!(res.is_err());
        assert_eq!(env.events().all().len(), 0);
    }
}
