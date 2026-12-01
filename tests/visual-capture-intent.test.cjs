const assert=require('node:assert/strict');
const {test}=require('node:test');
const {mayHaveVisualCaptureCondition,isUnambiguousVisualCaptureSubject}=require('../entry/src/main/ets/core/domain/VisualCaptureIntent.ets');
const box=(id,left=.4,width=.2)=>({id,left,top:.1,width,height:.7});
const subject=(overrides={})=>({tracking:true,selectedIdCandidate:13,trackingAt:1000,detectionAt:1000,
  overlay:[box(13)],candidates:[box(13)],...overrides});

test('generic routing catches conditional requests without recognizing the event or action',()=>{
  for(const text of ['当我打电话的时候给我拍一个特写镜头','我打电话的时候给我拍一个特写镜头',
    '当我挥手时给我拍特写','等妈妈坐下再拍照','看到狗跑过来就录像','如果天黑就起飞',
    '一抬头就拍照','我一笑就开始跟随','动作之后再拍一张','他站起来后再降落','我准备好了以后再绕圈',
    '小艺，现在等我拿起手机再拍','给我拍个特写，等我打电话以后再拍','假如我点头就返航',
    '在我起身时开始录像','我转身后给我拍一张','等到人走过来再停止','我挥手就给我拍特写',
    '我坐下就给我拍','妈妈坐下就给妈妈拍照']) {
    assert.equal(mayHaveVisualCaptureCondition(text),true,text);
  }
});
test('ordinary subject descriptions, immediate requests and movement sequences keep their route',()=>{
  for(const text of ['给正在打电话的人拍特写','给小时候认识的同学拍','现在就拍','现在就给我拍个特写',
    '此时给我拍照','给妈妈拍特写','给我拍一张','前进2秒，再左移1秒，最后右转3秒',
    '前进2秒后再左移1秒','先前进1秒然后后退1秒','前进2秒就左移1秒','马上就给我拍',
    '我现在就给我拍','小艺，起飞','']) {
    assert.equal(mayHaveVisualCaptureCondition(text),false,text);
  }
});
test('the fixed FLOW reply can be attributed to a single currently tracked candidate',()=>{
  assert.equal(isUnambiguousVisualCaptureSubject(subject(),13,1000),true);
  const scanRetired=subject({candidates:[],detectionAt:undefined,selectedIdCandidate:undefined});
  assert.equal(isUnambiguousVisualCaptureSubject(scanRetired,13,1000),true);
  assert.equal(isUnambiguousVisualCaptureSubject({...scanRetired,trackingAt:499},13,1000),false);
  assert.equal(isUnambiguousVisualCaptureSubject({...scanRetired,selectedIdCandidate:11},13,1000),false);
  assert.equal(isUnambiguousVisualCaptureSubject({...scanRetired,candidates:[box(13)]},13,1000),false);
});

test('another candidate anywhere in the frame makes a reply without location ambiguous',()=>{
  for(const candidates of [[box(13),box(11,.02,.1)],[box(13),box(11,.5,.1)],[box(11)],[box(13),box(13)]]) {
    assert.equal(isUnambiguousVisualCaptureSubject(subject({candidates}),13,1000),false);
  }
});

test('missing, expired, future or mismatched tracking cannot identify the actor',()=>{
  for(const s of [undefined,subject({tracking:false}),subject({selectedIdCandidate:11}),subject({overlay:[]}),
    subject({overlay:[box(11)]}),subject({overlay:[box(13),box(11)]}),subject({trackingAt:499}),
    subject({trackingAt:1001}),subject({detectionAt:499}),subject({detectionAt:1001}),
    subject({overlay:undefined}),subject({candidates:undefined})]) {
    assert.equal(isUnambiguousVisualCaptureSubject(s,13,1000),false);
  }
  assert.equal(isUnambiguousVisualCaptureSubject(subject({trackingAt:500,detectionAt:500}),13,1000),true);
});

test('invalid candidate identifiers and unsafe normalized geometry fail closed',()=>{
  for(const invalid of [box(-1),box(256),box(1.5),{...box(13),left:NaN},{...box(13),top:-.1},
    {...box(13),width:0},{...box(13),height:Infinity},{...box(13),left:.9,width:.2},null]) {
    assert.equal(isUnambiguousVisualCaptureSubject(subject({overlay:[invalid]}),13,1000),false);
    assert.equal(isUnambiguousVisualCaptureSubject(subject({candidates:[invalid]}),13,1000),false);
  }
  for(const id of [-1,256,1.5,NaN])assert.equal(isUnambiguousVisualCaptureSubject(subject(),id,1000),false);
});
