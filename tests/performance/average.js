import http from "k6/http";
import { check, sleep } from "k6";

export const options = {
    stages: [
        { duration: "30s", target: 20 },
        { duration: "1m", target: 20 },
        { duration: "30s", target: 0 },
    ],
    thresholds: {
        http_req_failed: ["rate<0.02"],
        http_req_duration: ["p(95)<800", "p(99)<1500"],
    },
};

const BASE_URL = __ENV.TARGET_URL || "http://127.0.0.1:3002";

export default function () {
    const response = http.get(`${BASE_URL}/places?parking=0&wifi=1&limit=50`);

    check(response, { "status 200": (res) => res.status === 200 });

    sleep(1);
}
