const test=require("node:test");
const assert=require("node:assert/strict");
test("Android self-test is scoped to registered devices and call pushes are data-only",async t=>{
  process.env.DATABASE_URL="postgres://localhost:1/unused";
  const {privateKey}=require("node:crypto").generateKeyPairSync("rsa",{modulusLength:2048});
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON=JSON.stringify({project_id:"breev-chat",client_email:"test@example.com",private_key:privateKey.export({format:"pem",type:"pkcs8"})});
  const fcm=require("../dist/services/fcm");
  t.mock.method(require("../dist/db").db,"execute",async()=>({rows:[{token:"registered"}]}));
  const sent=[];
  t.mock.method(global,"fetch",async(url,opts)=>{
    if(url.includes("oauth2")) return Response.json({access_token:"mock"});
    sent.push(JSON.parse(opts.body).message);
    return Response.json({});
  });
  assert.match(await fcm.testAndroid("me","other"),/missing/);
  assert.equal(sent.length,0);
  assert.match(await fcm.testAndroid("me","registered"),/accepted/);
  assert.equal(sent[0].data.type,"breev_test");
  await fcm.sendIncomingCallPush({userId:"me",callId:"call",ticket:"ticket",mediaType:"audio"});
  assert.equal(sent[1].notification,undefined);
  assert.equal(sent[1].android.priority,"HIGH");
  assert.equal(sent[1].data.ticket,"ticket");
  await fcm.sendNewMessagePush({userId:"me",senderName:"Sam",conversationId:"chat",messageId:"msg"});
  assert.equal(sent[2].android.notification.channel_id,"breev_messages");
});
