# Synthetic fixtures for R14 and R15

- `cck8_dose_response.csv` simulates CCK-8 viability for one compound at eight active concentrations plus a 0 µM vehicle control. The three biological replicates represent independent experiments, each with one viability summary per concentration. Viability is on a percent scale relative to the vehicle baseline. The generating four-parameter logistic curve has a top of 100%, a bottom of 8%, a central IC50 of 2.5 µM, and a Hill slope of 1.2. The IC50 varies slightly by experiment and readings include measurement noise.
- `diagnostic_accuracy.csv` simulates seven separate studies of one index test against a reference standard. Study sizes, sensitivity, and specificity vary. The counts are ordered true positive, false positive, false negative, and true negative.

Both CSVs use fixed seeds. Run `python3 make_tool_cases.py [output_dir]` from this directory to regenerate them.
