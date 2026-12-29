#!/usr/bin/env bash
set -euo pipefail
source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
export COMPAIR_ROOT=$(cd "$source_dir/../../.." && pwd)
work_dir=${COMPAIR_FILM_WORK:-"$COMPAIR_ROOT/.data/demo"}
python_bin=${COMPAIR_FILM_PYTHON:-python3}
mkdir -p "$work_dir/cut"
cd "$work_dir"
"$python_bin" "$source_dir/bake.py"
node "$source_dir/capture.cjs"
g++ -O3 -std=c++17 "$source_dir/render.cpp" -o ./render
for id in 0 9 99; do
  frames=246
  folder="r$id"
  if [ "$id" -eq 0 ]; then folder=rmain; fi
  mkdir -p "cut/$folder"
  ./render 0 "$frames" "$id" | ffmpeg -v error -y -f rawvideo -pixel_format rgb24 -video_size 960x960 -framerate 60 -i - -compression_level 1 -start_number 0 "cut/$folder/%d.png"
done
node "$source_dir/compose.cjs" | ffmpeg -v warning -y -f rawvideo -video_size 1920x1080 -pix_fmt rgba -framerate 60 -i - -vf scale=out_color_matrix=bt709:out_range=tv,format=yuv420p -colorspace bt709 -color_trc bt709 -color_primaries bt709 -c:v libx264 -threads 3 -preset veryfast -crf 14 -movflags +faststart cut/master.mp4
OPENBLAS_NUM_THREADS=1 "$python_bin" "$source_dir/score.py"
ffmpeg -xerror -v error -y -i cut/master.mp4 -i cut/score.wav -c:v libx264 -preset fast -threads 3 -crf 18 -maxrate 1600k -bufsize 3200k -pix_fmt yuv420p -g 120 -c:a aac -b:a 160k -movflags +faststart -metadata title="Compair — STEP review" -metadata comment="Gantry demo MIT; DoomCube frame GPL-3.0" cut/compair.mp4
ffprobe -v error -show_entries stream=codec_name,duration,r_frame_rate,nb_frames -of csv cut/compair.mp4

ffmpeg -v error -y -framerate 60 -start_number 0 -i cut/rmain/%d.png -filter_complex "[0:v]split[a][b];[b]reverse[r];[a][r]concat=n=2:v=1:a=0,scale=900:900,format=yuv420p[v]" -map "[v]" -c:v libx264 -preset fast -crf 22 -threads 2 -movflags +faststart cut/orbit.mp4
ffmpeg -v error -y -ss 1 -i cut/orbit.mp4 -frames:v 1 -q:v 3 cut/orbit.jpg
