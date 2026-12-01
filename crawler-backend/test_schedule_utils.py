import unittest
from main import _normalize_time_list


class TestScheduleUtils(unittest.TestCase):
    def test_valid_dedup_and_sort(self):
        self.assertEqual(
            _normalize_time_list(["17:30", "7:05", " 17:30 ", "09:15"]),
            ["07:05", "09:15", "17:30"],
        )

    def test_rejects_invalid_entries(self):
        for bad in ["25:00", "12:60", "abc"]:
            with self.assertRaises(ValueError):
                _normalize_time_list([bad])

    def test_ignores_blank_strings_and_empty_list(self):
        self.assertEqual(_normalize_time_list(["", "  "]), [])
        self.assertEqual(_normalize_time_list([]), [])


if __name__ == "__main__":
    unittest.main()
