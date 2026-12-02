# Gaps

Two of the six presets need something `@pwngh/economy-lab` 0.7.0 does not offer through its public API. Their code and tests are in this repository, and they pass against the unreleased economy-lab changes below. They need a published economy-lab to run from `npm start`.

| Preset | What its test needs | What 0.7.0 is missing | Fixed in |
| --- | --- | --- | --- |
| Online store | Refund 10 of a 50 payment and restore 6 store credits and 4 points. | `refund` takes only an `orderId` and reverses the whole sale. | [economy-lab#6](https://github.com/pwngh/economy-lab/pull/6): `refund` takes an `amount`. |
| Loyalty | Redeem 30 points for a reward with zero seller earnings. | `spend` pays sellers for the points-funded part. | [economy-lab#7](https://github.com/pwngh/economy-lab/pull/7): `spend` takes `merchantFunded`. |

When the owner publishes an economy-lab with both changes, the pin in `package.json` moves to it. That economy-lab release keeps its PostgreSQL store in `@pwngh/economy-postgres`, so that package becomes a dev dependency for the PostgreSQL tests at the same time.
