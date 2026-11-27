import unittest
from datetime import datetime, timezone
from math import hypot
from unittest.mock import patch

import app
from solar_ephemeris import EXTRA_OBJECTS, PLANETS, solar_ephemeris, solar_extra_positions


class SolarEphemerisTests(unittest.TestCase):
    def test_positions_and_orbits_at_known_epoch(self):
        data = solar_ephemeris(datetime(2026, 11, 27, tzinfo=timezone.utc))
        self.assertEqual(data["timestamp"], "2026-11-27T00:00:00Z")
        self.assertEqual(set(data["planets"]), set(PLANETS))
        earth = data["planets"]["Earth"]
        for actual, expected in zip(earth["position"],
                                    [0.4268769139911684, -0.00005972945625300357, -0.8897477176758046]):
            self.assertAlmostEqual(actual, expected, places=9)
        self.assertEqual(earth["reference"], "planet centre")
        self.assertEqual(data["planets"]["Mars"]["reference"], "system barycentre")
        for planet in data["planets"].values():
            self.assertEqual(len(planet["orbit"]), 193)
            self.assertEqual(planet["position"], planet["orbit"][96])

    def test_rejects_naive_datetime(self):
        with self.assertRaises(ValueError):
            solar_ephemeris(datetime(2026, 1, 1))

    def test_named_objects_and_planet_kernel_isolation(self):
        date = datetime(2026, 11, 27, tzinfo=timezone.utc)
        before = solar_ephemeris(date)
        data = solar_extra_positions(date)
        self.assertEqual(data["unavailable"], [])
        self.assertEqual({obj["name"] for obj in data["objects"]}, set(EXTRA_OBJECTS))
        voyager = next(obj for obj in data["objects"] if obj["name"] == "Voyager 1")
        self.assertAlmostEqual(hypot(*voyager["position"]), 172.473, places=2)
        self.assertEqual(before["planets"]["Earth"]["position"],
                         solar_ephemeris(date)["planets"]["Earth"]["position"])

    def test_out_of_coverage_keeps_available_voyagers(self):
        data = solar_extra_positions(datetime(2052, 1, 1, tzinfo=timezone.utc))
        self.assertIn("1P/Halley", data["unavailable"])
        self.assertNotIn("Voyager 1", data["unavailable"])
        self.assertIn("Voyager 1", {obj["name"] for obj in data["objects"]})

    def test_endpoint_and_missing_kernel_error(self):
        client = app.app.test_client()
        response = client.get("/api/solar-ephemeris")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.assertEqual(set(response.json["planets"]), set(PLANETS))
        with patch.object(app, "solar_ephemeris", side_effect=FileNotFoundError("missing kernel")):
            response = client.get("/api/solar-ephemeris")
        self.assertEqual(response.status_code, 503)
        self.assertIn("missing kernel", response.json["error"])
        response = client.get("/api/solar-extras")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.assertEqual({obj["name"] for obj in response.json["objects"]}, set(EXTRA_OBJECTS))
        with patch.object(app, "solar_extra_positions", side_effect=FileNotFoundError("missing extras")):
            response = client.get("/api/solar-extras")
        self.assertEqual(response.status_code, 503)
        self.assertIn("missing extras", response.json["error"])


if __name__ == "__main__":
    unittest.main()
