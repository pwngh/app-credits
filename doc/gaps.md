# Gaps

Two of the six presets need something `@pwngh/economy-lab` 0.7.0 does not offer through its public API. They are dropped until it does. Nothing here works around them.

| Preset | What its test needs | What 0.7.0 is missing |
| --- | --- | --- |
| Online store | Refund 10 of a 50 payment and restore 6 store credits and 4 points. | `refund` takes only an `orderId` and reverses the whole sale. There is no partial refund with an amount. |
| Loyalty | Redeem 30 points for a reward with zero seller earnings. | `spend` requires `recipients` and credits each one's earnings, including the points-funded part. There is no redemption that spends points without paying a seller. |

Granting points with `grantPromo` and expiring them with the worker's promo sweep both work in 0.7.0.
