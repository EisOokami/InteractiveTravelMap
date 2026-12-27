import http from "k6/http";
import { check, sleep } from "k6";

export const options = {
    stages: [
        { duration: "30s", target: 50 },
        { duration: "1m", target: 100 },
        { duration: "30s", target: 0 },
    ],
    thresholds: {
        http_req_failed: ["rate<0.05"],
        http_req_duration: ["p(95)<1500"],
    },
};

const BASE_URL = __ENV.TARGET_URL || "http://127.0.0.1:3002";

export default function () {
    const response = http.get(`${BASE_URL}/places?limit=100`);

    check(response, { "not 5xx": (res) => res.status < 500 });

    sleep(0.3);
}
