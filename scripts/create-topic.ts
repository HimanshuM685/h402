// Create the marketplace HCS topic. Submit key = operator key, so only the marketplace can post.
import { Client, PrivateKey, TopicCreateTransaction } from "@hiero-ledger/sdk";

const key = PrivateKey.fromStringECDSA(process.env.OPERATOR_KEY!);
const client = Client.forTestnet().setOperator(process.env.OPERATOR_ID!, key);
const rc = await (await new TopicCreateTransaction()
  .setTopicMemo("h402 marketplace: listing + settlement events (v1)")
  .setSubmitKey(key.publicKey)
  .execute(client)).getReceipt(client);
console.log(`HCS_TOPIC_ID=${rc.topicId}`);
console.log(`https://hashscan.io/testnet/topic/${rc.topicId}`);
client.close();
