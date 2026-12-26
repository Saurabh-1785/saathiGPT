# Discovery note: NDR rescue pilot

For Ritu Malhotra (operations), Karan (TMS) and Fatima (NDR desk). Every number comes from the client brief or the kick-off call.

## 1. The problem

About 18% of cash-on-delivery shipments fail on the first attempt (an NDR, a non-delivery report), and each parcel that goes back (an RTO, a return to origin) costs the brand ₹150 to ₹200. A desk of 40 people calls customers from a spreadsheet and reaches about 35% of them, usually after the courier has already marked the parcel for return.

## 2. Users

| User | What they need |
| --- | --- |
| Customer | Fix the delivery in a few short messages, in their own language |
| Desk agent (Fatima's team) | See every chat, find the ones that need a person, take over |
| Operations head (Ritu) | See how many shipments were rescued and what each one cost |
| TMS engineer (Karan) | No double bookings, and no more than 30 calls a minute |
| Brand | No promise of a refund, a discount or free delivery in its name |

## 3. Today's process

1. The courier cannot deliver. The TMS creates an NDR.
2. The NDR reaches the desk in a spreadsheet.
3. An agent calls the customer and often gets no answer.
4. By then the courier has usually marked the parcel for return.
5. The parcel goes back, and the brand pays the freight both ways.

**Where it breaks:** between steps 3 and 4. The call comes too late, and most customers do not answer. So the pilot has to write to the customer early, on chat, and put the answer in the TMS before the courier's next run.

## 4. Metrics

| Metric | Today | 4-week target | Can this pilot measure it? |
| --- | --- | --- | --- |
| RTO rate on pilot brands | 31% | Below 24% | **No**, it needs real deliveries |
| Re-attempt success | Not given | Above 70% | **No**, for the same reason |
| Median time to resolve | Not given | Under 2 hours | Yes, from the first message |
| Customers reached | About 35% | Not given | Yes, as the share who reply |
| First message in 30 minutes | Not given | Everyone | Yes, for new NDRs |
| Cost per rescue | Not given | Not above ₹10 | Yes, as an estimate |

"Rescued" means that a new delivery is booked in the TMS. **A booking is not a delivery**, and the sandbox does not say if a parcel arrived. All customers in the pilot are simulated, so the numbers show that the tool works, not how real customers will behave.

## 5. Scope

**In scope:** a chat that opens for each failure reason in English, Hinglish, Hindi or Tamil; a new day and slot, a corrected address with a pincode check, a switch to online payment, or a return; one "yes" before each change; one reminder; STOP; writing the result to the TMS once; a console with every chat, a timeline, takeover and metrics.

| Out of scope | Why |
| --- | --- |
| Real WhatsApp | A web chat tests the same conversation and TMS write |
| Voice calls | The brief asks for chat. The desk can still call. |
| Refunds, discounts, free delivery | Nobody may promise them (brief) |
| Sending payment links | The TMS sends them (call) |
| Moving a parcel to another city | The risk of a wrong address is high, so a person decides |
| Return when a customer is silent | After one reminder the chat goes to Ritu's team (call) |
| Proof that a parcel was delivered | The sandbox has no delivery results |

## 6. Risks

| Risk | What we do about it |
| --- | --- |
| A parcel booked twice, as last quarter | One "yes" makes one write, and every retry uses the same Idempotency-Key. If it stays unclear, a person checks. |
| Personal data in AI logs | Phone numbers and names are masked. A message with an address is not sent to the AI, but our detector can miss an unusual address. |
| A promise the brand must pay for | The AI writes no customer text. Every bot reply is a fixed text. |
| A message after STOP | The opt-out is checked again each time a message is saved |
| The TMS is down | Retries, then "noted, not confirmed yet" to the customer. The bot says "booked" only after the TMS confirms. |
| The bot misunderstands | The customer sees the exact date or address and must say yes |

## 7. Open questions, with my assumption for each

1. Are 18% (first-attempt failure) and 31% (RTO) shares of the same orders? *No: fewer orders fail than return, so the bases differ.*
2. Which hours do the three slots cover? *Morning ends at noon, and evening starts in the late afternoon.*
3. In the sandbox, a second booking replaces the first. Is production the same? *Yes. Karan should confirm it before a rollout.*
4. May we message customers at night? *Yes in the pilot, because the brief asks for a message within 30 minutes.*
5. How long may we keep chats? *Until the pilot ends. For a rollout, Legal should set the period.*
