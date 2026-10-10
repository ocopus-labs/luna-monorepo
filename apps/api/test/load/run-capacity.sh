#!/usr/bin/env bash
# Step load: runs capacity.js at each user level and samples API/Postgres.
#   bash test/load/run-capacity.sh 80 160 320 640
# Env: RAMP (1m), HOLD (2m), PACE (1), API_PORT (3100, or a comma list),
#      BASES (comma list of API URLs to spread VUs over), TAG (results suffix)
set -u
cd "$(dirname "$0")"
mkdir -p results
RAMP=${RAMP:-1m}; HOLD=${HOLD:-2m}; PACE=${PACE:-1}; API_PORT=${API_PORT:-3100}
to_s() { local v=$1; case $v in *m) echo $(( ${v%m} * 60 ));; *s) echo ${v%s};; *) echo $v;; esac; }
secs=$(( $(to_s "$RAMP") + $(to_s "$HOLD") + 15 ))
for users in "$@"; do
  tag="u${users}-p${PACE}${TAG:+-$TAG}"
  echo "=== $users users (pace $PACE) ==="
  powershell -NoProfile -File sample.ps1 -ApiPort "$API_PORT" -Out "results/res-$tag.csv" -Seconds "$secs" &
  sampler=$!
  k6 run -q ${BASES:+-e BASES="$BASES"} -e USERS="$users" -e PACE="$PACE" -e RAMP="$RAMP" -e HOLD="$HOLD" \
    -e OUT="results/cap-$tag.json" capacity.js > "results/cap-$tag.txt" 2>&1
  wait $sampler
  node -e "
    const r=require('./results/cap-$tag.json');
    const csv=require('fs').readFileSync('results/res-$tag.csv','utf8').trim().split('\n').slice(1).map(l=>l.split(',').map(Number));
    const hold=csv.filter(r=>r[0]>=$(to_s "$RAMP"));
    const avg=i=>(hold.reduce((a,r)=>a+r[i],0)/hold.length).toFixed(0);
    const max=i=>Math.max(...hold.map(r=>r[i])).toFixed(0);
    console.log(JSON.stringify({users:$users,rps:+r.rps.toFixed(1),failed:+(r.failedRate*100).toFixed(2)+'%',p50:+r.p50.toFixed(1),p95:+r.p95.toFixed(1),p99:+r.p99.toFixed(1),staffP95:+(r.staffP95||0).toFixed(1),guestP95:+(r.guestP95||0).toFixed(1),thr429:r.throttled429,apiCpu:avg(1)+'/'+max(1),apiRssMb:max(2),pgCpu:avg(3)+'/'+max(3),hostCpu:avg(5)+'/'+max(5)}));
  " | tee -a results/capacity-steps.jsonl
done
