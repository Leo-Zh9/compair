#!/usr/bin/env bash
set -euo pipefail
source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
export DATUM_ROOT=$(cd "$source_dir/../../.." && pwd)
work_dir=${DATUM_FILM_WORK:-"$DATUM_ROOT/.data/demo"}
python_bin=${DATUM_FILM_PYTHON:-python3}
mkdir -p "$work_dir/cut"
cd "$work_dir"
"$python_bin" "$source_dir/bake.py"
"$python_bin" "$source_dir/latches.py"
node "$source_dir/capture.cjs"
g++ -O3 -std=c++17 "$source_dir/render.cpp" -o ./render
for id in 0 19 99; do
  frames=390
  if [ "$id" -eq 0 ]; then frames=255; fi
  mkdir -p "cut/r$id"
  ./render 0 "$frames" "$id" | ffmpeg -v error -y -f rawvideo -pixel_format rgb24 -video_size 960x960 -framerate 60 -i - -compression_level 1 -start_number 0 "cut/r$id/%d.png"
done
node "$source_dir/compose.cjs" | ffmpeg -v warning -y -f rawvideo -video_size 1920x1080 -pix_fmt rgba -framerate 60 -i - -vf scale=out_color_matrix=bt709:out_range=tv,format=yuv420p -colorspace bt709 -color_trc bt709 -color_primaries bt709 -c:v libx264 -threads 3 -preset veryfast -crf 14 -movflags +faststart cut/master.mp4
OPENBLAS_NUM_THREADS=1 "$python_bin" "$source_dir/score.py"
ffmpeg -xerror -v error -y -i cut/master.mp4 -i cut/score.wav -c:v libx264 -preset fast -threads 3 -crf 18 -maxrate 2760k -bufsize 4000k -pix_fmt yuv420p -g 120 -c:a aac -b:a 160k -movflags +faststart -metadata title="Datum — STEP review" -metadata comment="Clockwork2 model by Voron Design, GPL-3.0" cut/datum.mp4
ffprobe -v error -show_entries stream=codec_name,duration,r_frame_rate,nb_frames -of csv cut/datum.mp4
