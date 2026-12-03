package media

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"io"
	"math"
	"os"
)

type tfraEntry struct {
	time       uint64
	moofOffset uint64
}

type durationPatch struct {
	fileOffset int64
	is64Bit    bool
	timescale  uint32
	trackID    uint32 // 0 means movie timescale (mvhd/mehd/tkhd)
}

// MergeFMP4SegmentsToFile writes one or more fragmented MP4 (fMP4) segments into a single
// seekable, standards-compliant MP4 file with exact duration metadata (mvhd, mehd, tkhd, mdhd)
// and an ISO 14496-12 mfra (tfra + mfro) keyframe random-access seek index at the end of the file.
// This ensures Windows Media Player, VLC, QuickTime, and browsers display the exact duration
// and allow smooth scrubbing anywhere in the downloaded video.
func MergeFMP4SegmentsToFile(outFile *os.File, filePaths []string, trimEndSec float64) error {
	if len(filePaths) == 0 {
		return fmt.Errorf("no segments to merge")
	}

	var initWritten bool
	var currentOffset int64
	var mvhdTimescale uint32 = 1000
	var patches []durationPatch

	timescales := make(map[uint32]uint32)
	trackOffsets := make(map[uint32]uint64)
	trackKeyframes := make(map[uint32][]tfraEntry)
	lastAudioIndexTime := make(map[uint32]uint64)
	var seqNum uint32 = 1

	writeTracked := func(b []byte) error {
		n, err := outFile.Write(b)
		currentOffset += int64(n)
		return err
	}

	for idx, path := range filePaths {
		isLast := idx == len(filePaths)-1
		data, err := os.ReadFile(path)
		if err != nil || len(data) < 32 {
			continue
		}

		pos := 0
		segFirstTFDT := make(map[uint32]uint64)
		segLastTFDT := make(map[uint32]uint64)
		segLastStep := make(map[uint32]uint64)
		segHasFirst := make(map[uint32]bool)
		segHasSecond := make(map[uint32]bool)

		for pos+8 <= len(data) {
			boxSize := int(binary.BigEndian.Uint32(data[pos : pos+4]))
			boxType := string(data[pos+4 : pos+8])
			if boxSize < 8 || pos+boxSize > len(data) {
				break
			}
			boxBytes := data[pos : pos+boxSize]

			switch boxType {
			case "ftyp":
				if !initWritten {
					if err := writeTracked(boxBytes); err != nil {
						return err
					}
				}
			case "moov":
				if !initWritten {
					moovStartOffset := currentOffset
					patchedMoov, ts, mvhdTS, moovPatches := prepareSeekableMoov(boxBytes, moovStartOffset)
					for k, v := range ts {
						timescales[k] = v
					}
					if mvhdTS > 0 {
						mvhdTimescale = mvhdTS
					}
					patches = append(patches, moovPatches...)
					if err := writeTracked(patchedMoov); err != nil {
						return err
					}
					initWritten = true
				}
			case "moof":
				mdatPos := pos + boxSize
				if mdatPos+8 > len(data) {
					pos += boxSize
					continue
				}
				mdatSize := int(binary.BigEndian.Uint32(data[mdatPos : mdatPos+4]))
				mdatType := string(data[mdatPos+4 : mdatPos+8])
				if mdatType != "mdat" || mdatSize < 8 || mdatPos+mdatSize > len(data) {
					pos += boxSize
					continue
				}
				mdatBytes := data[mdatPos : mdatPos+mdatSize]

				moofCopy := make([]byte, len(boxBytes))
				copy(moofCopy, boxBytes)

				trackID, origTFDT, defaultDur, isKeyframe, hasTFDT := inspectMoof(moofCopy)
				if !hasTFDT {
					pos = mdatPos + mdatSize
					continue
				}

				if isLast && trimEndSec > 0 {
					ts := timescales[trackID]
					if ts == 0 {
						ts = 90000
					}
					fragSec := float64(origTFDT) / float64(ts)
					if fragSec > trimEndSec {
						pos = mdatPos + mdatSize
						continue
					}
				}

				if !segHasFirst[trackID] {
					segFirstTFDT[trackID] = origTFDT
					segHasFirst[trackID] = true
				} else if origTFDT > segLastTFDT[trackID] {
					step := origTFDT - segLastTFDT[trackID]
					if step > 0 {
						segLastStep[trackID] = step
						segHasSecond[trackID] = true
					}
				}
				if origTFDT >= segLastTFDT[trackID] {
					segLastTFDT[trackID] = origTFDT
				}
				if !segHasSecond[trackID] && defaultDur > 0 {
					segLastStep[trackID] = uint64(defaultDur)
				}

				relTFDT := uint64(0)
				if origTFDT >= segFirstTFDT[trackID] {
					relTFDT = origTFDT - segFirstTFDT[trackID]
				}
				newTFDT := trackOffsets[trackID] + relTFDT

				patchMoof(moofCopy, seqNum, newTFDT)
				seqNum++

				moofFileOffset := uint64(currentOffset)
				if err := writeTracked(moofCopy); err != nil {
					return err
				}
				if err := writeTracked(mdatBytes); err != nil {
					return err
				}

				// Index video keyframes (track 1) and periodic audio sync points (every ~1s) for mfra
				ts := timescales[trackID]
				if trackID == 1 {
					if isKeyframe {
						trackKeyframes[trackID] = append(trackKeyframes[trackID], tfraEntry{
							time:       newTFDT,
							moofOffset: moofFileOffset,
						})
					}
				} else if isKeyframe {
					if len(trackKeyframes[trackID]) == 0 || (ts > 0 && newTFDT >= lastAudioIndexTime[trackID]+uint64(ts)) {
						trackKeyframes[trackID] = append(trackKeyframes[trackID], tfraEntry{
							time:       newTFDT,
							moofOffset: moofFileOffset,
						})
						lastAudioIndexTime[trackID] = newTFDT
					}
				}

				pos = mdatPos + mdatSize
				continue
			}

			pos += boxSize
		}

		// Advance per-track offsets and synchronize video/audio at segment boundaries
		maxDurationSec := 0.0
		for tid, hasFirst := range segHasFirst {
			if !hasFirst {
				continue
			}
			span := uint64(0)
			if segLastTFDT[tid] >= segFirstTFDT[tid] {
				span = segLastTFDT[tid] - segFirstTFDT[tid]
			}
			step := segLastStep[tid]
			if step == 0 {
				ts := timescales[tid]
				if ts > 0 {
					step = uint64(ts / 25)
				} else {
					step = 3600
				}
			}
			trackOffsets[tid] += span + step

			ts := timescales[tid]
			if ts > 0 {
				sec := float64(trackOffsets[tid]) / float64(ts)
				if sec > maxDurationSec {
					maxDurationSec = sec
				}
			}
		}

		if maxDurationSec > 0 {
			for tid, ts := range timescales {
				if ts > 0 {
					aligned := uint64(math.Round(maxDurationSec * float64(ts)))
					if aligned > trackOffsets[tid] {
						trackOffsets[tid] = aligned
					}
				}
			}
		}
	}

	if !initWritten {
		return fmt.Errorf("no valid MP4 segments found to export")
	}

	// Compute final total duration in seconds
	totalDurationSec := 0.0
	for tid, off := range trackOffsets {
		ts := timescales[tid]
		if ts > 0 {
			sec := float64(off) / float64(ts)
			if sec > totalDurationSec {
				totalDurationSec = sec
			}
		}
	}

	// Append ISO 14496-12 mfra (tfra + mfro) seek index at the end of the file
	mfraBytes := buildMFRABox(trackKeyframes)
	if len(mfraBytes) > 0 {
		if err := writeTracked(mfraBytes); err != nil {
			return err
		}
	}

	// Patch mvhd, mehd, tkhd, and mdhd durations back into the moov header
	movieDurationTicks := uint64(math.Round(totalDurationSec * float64(mvhdTimescale)))
	for _, p := range patches {
		val := movieDurationTicks
		if p.trackID > 0 {
			if off, ok := trackOffsets[p.trackID]; ok {
				val = off
			} else if p.timescale > 0 {
				val = uint64(math.Round(totalDurationSec * float64(p.timescale)))
			}
		}
		if p.is64Bit {
			var buf [8]byte
			binary.BigEndian.PutUint64(buf[:], val)
			if _, err := outFile.WriteAt(buf[:], p.fileOffset); err != nil {
				return err
			}
		} else {
			if val > math.MaxUint32 {
				val = math.MaxUint32
			}
			var buf [4]byte
			binary.BigEndian.PutUint32(buf[:], uint32(val))
			if _, err := outFile.WriteAt(buf[:], p.fileOffset); err != nil {
				return err
			}
		}
	}

	_, err := outFile.Seek(0, io.SeekStart)
	return err
}

// prepareSeekableMoov clones moov, ensures mvex contains an mehd (Movie Extends Header) box,
// and returns the byte offsets of all duration fields to patch once total duration is known.
func prepareSeekableMoov(moov []byte, moovFileOffset int64) ([]byte, map[uint32]uint32, uint32, []durationPatch) {
	timescales := make(map[uint32]uint32)
	var mvhdTimescale uint32 = 1000
	var patches []durationPatch

	var out bytes.Buffer
	// Reserve 8-byte moov header
	out.Write(moov[:8])

	pos := 8
	for pos+8 <= len(moov) {
		sz := int(binary.BigEndian.Uint32(moov[pos : pos+4]))
		tp := string(moov[pos+4 : pos+8])
		if sz < 8 || pos+sz > len(moov) {
			break
		}
		box := moov[pos : pos+sz]
		boxStartInOut := int64(out.Len())

		switch tp {
		case "mvhd":
			out.Write(box)
			if len(box) >= 28 {
				ver := box[8]
				if ver == 1 && len(box) >= 36 {
					mvhdTimescale = binary.BigEndian.Uint32(box[28:32])
					patches = append(patches, durationPatch{
						fileOffset: moovFileOffset + boxStartInOut + 32,
						is64Bit:    true,
						timescale:  mvhdTimescale,
					})
				} else if ver == 0 {
					mvhdTimescale = binary.BigEndian.Uint32(box[20:24])
					patches = append(patches, durationPatch{
						fileOffset: moovFileOffset + boxStartInOut + 24,
						is64Bit:    false,
						timescale:  mvhdTimescale,
					})
				}
			}

		case "trak":
			out.Write(box)
			tid, ts, trakPatches := inspectTrakForPatches(box, moovFileOffset+boxStartInOut)
			if tid > 0 && ts > 0 {
				timescales[tid] = ts
			}
			patches = append(patches, trakPatches...)

		case "mvex":
			// Rebuild mvex to guarantee an mehd box is present
			hasMehd := false
			q := 8
			for q+8 <= len(box) {
				csz := int(binary.BigEndian.Uint32(box[q : q+4]))
				ctp := string(box[q+4 : q+8])
				if csz < 8 || q+csz > len(box) {
					break
				}
				if ctp == "mehd" {
					hasMehd = true
				}
				q += csz
			}

			if hasMehd {
				out.Write(box)
				q = 8
				for q+8 <= len(box) {
					csz := int(binary.BigEndian.Uint32(box[q : q+4]))
					ctp := string(box[q+4 : q+8])
					if csz < 8 || q+csz > len(box) {
						break
					}
					if ctp == "mehd" && csz >= 16 {
						ver := box[q+8]
						patches = append(patches, durationPatch{
							fileOffset: moovFileOffset + boxStartInOut + int64(q) + 12,
							is64Bit:    ver == 1 && csz >= 20,
						})
					}
					q += csz
				}
			} else {
				// Inject 16-byte mehd (version 0) right at the start of mvex
				newMvexSize := uint32(len(box) + 16)
				var mvexHeader [8]byte
				binary.BigEndian.PutUint32(mvexHeader[0:4], newMvexSize)
				copy(mvexHeader[4:8], "mvex")
				out.Write(mvexHeader[:])

				mehdStart := int64(out.Len())
				var mehd [16]byte
				binary.BigEndian.PutUint32(mehd[0:4], 16)
				copy(mehd[4:8], "mehd")
				// version=0, flags=0, fragment_duration=0 (patched later)
				out.Write(mehd[:])
				out.Write(box[8:])

				patches = append(patches, durationPatch{
					fileOffset: moovFileOffset + mehdStart + 12,
					is64Bit:    false,
				})
			}

		default:
			out.Write(box)
		}

		pos += sz
	}

	result := out.Bytes()
	binary.BigEndian.PutUint32(result[0:4], uint32(len(result)))
	return result, timescales, mvhdTimescale, patches
}

func inspectTrakForPatches(trak []byte, trakFileOffset int64) (trackID uint32, timescale uint32, patches []durationPatch) {
	pos := 8
	var tkhdPatch *durationPatch
	var mdhdPatch *durationPatch

	for pos+8 <= len(trak) {
		sz := int(binary.BigEndian.Uint32(trak[pos : pos+4]))
		tp := string(trak[pos+4 : pos+8])
		if sz < 8 || pos+sz > len(trak) {
			break
		}
		box := trak[pos : pos+sz]
		if tp == "tkhd" && len(box) >= 32 {
			ver := box[8]
			if ver == 1 && len(box) >= 44 {
				trackID = binary.BigEndian.Uint32(box[28:32])
				tkhdPatch = &durationPatch{
					fileOffset: trakFileOffset + int64(pos) + 36,
					is64Bit:    true,
				}
			} else if ver == 0 {
				trackID = binary.BigEndian.Uint32(box[20:24])
				tkhdPatch = &durationPatch{
					fileOffset: trakFileOffset + int64(pos) + 28,
					is64Bit:    false,
				}
			}
		} else if tp == "mdia" {
			mpos := 8
			for mpos+8 <= len(box) {
				msz := int(binary.BigEndian.Uint32(box[mpos : mpos+4]))
				mtp := string(box[mpos+4 : mpos+8])
				if msz < 8 || mpos+msz > len(box) {
					break
				}
				mbox := box[mpos : mpos+msz]
				if mtp == "mdhd" && len(mbox) >= 28 {
					ver := mbox[8]
					if ver == 1 && len(mbox) >= 40 {
						timescale = binary.BigEndian.Uint32(mbox[28:32])
						mdhdPatch = &durationPatch{
							fileOffset: trakFileOffset + int64(pos) + int64(mpos) + 32,
							is64Bit:    true,
							timescale:  timescale,
						}
					} else if ver == 0 {
						timescale = binary.BigEndian.Uint32(mbox[20:24])
						mdhdPatch = &durationPatch{
							fileOffset: trakFileOffset + int64(pos) + int64(mpos) + 24,
							is64Bit:    false,
							timescale:  timescale,
						}
					}
				}
				mpos += msz
			}
		}
		pos += sz
	}

	if tkhdPatch != nil {
		patches = append(patches, *tkhdPatch)
	}
	if mdhdPatch != nil && trackID > 0 {
		mdhdPatch.trackID = trackID
		patches = append(patches, *mdhdPatch)
	}
	return trackID, timescale, patches
}

func buildMFRABox(trackKeyframes map[uint32][]tfraEntry) []byte {
	var body bytes.Buffer

	// Deterministic track order (1, 2, ...)
	for tid := uint32(1); tid <= 8; tid++ {
		entries := trackKeyframes[tid]
		if len(entries) == 0 {
			continue
		}
		// tfra version 1: 12-byte fullbox header + track_id(4) + reserved/lengths(4) + count(4) + entries*(8+8+1+1+1=19)
		tfraSize := uint32(24 + len(entries)*19)
		var hdr [24]byte
		binary.BigEndian.PutUint32(hdr[0:4], tfraSize)
		copy(hdr[4:8], "tfra")
		hdr[8] = 1 // version 1 (64-bit time & moof_offset)
		binary.BigEndian.PutUint32(hdr[12:16], tid)
		// hdr[16:20] = 0 -> length_size_of_traf_num=0 (1 byte), trun=0 (1 byte), sample=0 (1 byte)
		binary.BigEndian.PutUint32(hdr[20:24], uint32(len(entries)))
		body.Write(hdr[:])

		var entryBuf [19]byte
		entryBuf[16] = 1 // traf_number
		entryBuf[17] = 1 // trun_number
		entryBuf[18] = 1 // sample_number
		for _, e := range entries {
			binary.BigEndian.PutUint64(entryBuf[0:8], e.time)
			binary.BigEndian.PutUint64(entryBuf[8:16], e.moofOffset)
			body.Write(entryBuf[:])
		}
	}

	if body.Len() == 0 {
		return nil
	}

	// Total mfra size = 8 (mfra header) + body + 16 (mfro)
	totalSize := uint32(8 + body.Len() + 16)
	var mfra bytes.Buffer
	var mfraHdr [8]byte
	binary.BigEndian.PutUint32(mfraHdr[0:4], totalSize)
	copy(mfraHdr[4:8], "mfra")
	mfra.Write(mfraHdr[:])
	mfra.Write(body.Bytes())

	// mfro box (16 bytes)
	var mfro [16]byte
	binary.BigEndian.PutUint32(mfro[0:4], 16)
	copy(mfro[4:8], "mfro")
	binary.BigEndian.PutUint32(mfro[12:16], totalSize)
	mfra.Write(mfro[:])

	return mfra.Bytes()
}

func inspectMoof(moof []byte) (trackID uint32, tfdt uint64, defaultDur uint32, isKeyframe bool, hasTFDT bool) {
	isKeyframe = true
	pos := 8
	for pos+8 <= len(moof) {
		sz := int(binary.BigEndian.Uint32(moof[pos : pos+4]))
		tp := string(moof[pos+4 : pos+8])
		if sz < 8 || pos+sz > len(moof) {
			break
		}
		if tp == "traf" {
			traf := moof[pos : pos+sz]
			tpos := 8
			for tpos+8 <= len(traf) {
				tsz := int(binary.BigEndian.Uint32(traf[tpos : tpos+4]))
				ttp := string(traf[tpos+4 : tpos+8])
				if tsz < 8 || tpos+tsz > len(traf) {
					break
				}
				tbox := traf[tpos : tpos+tsz]
				if ttp == "tfhd" && len(tbox) >= 16 {
					flags := uint32(tbox[9])<<16 | uint32(tbox[10])<<8 | uint32(tbox[11])
					trackID = binary.BigEndian.Uint32(tbox[12:16])
					off := 16
					if flags&0x000001 != 0 {
						off += 8 // base-data-offset
					}
					if flags&0x000002 != 0 {
						off += 4 // sample-description-index
					}
					if flags&0x000008 != 0 && off+4 <= len(tbox) {
						defaultDur = binary.BigEndian.Uint32(tbox[off : off+4])
						off += 4
					}
					if flags&0x000010 != 0 {
						off += 4 // default-sample-size
					}
					if flags&0x000020 != 0 && off+4 <= len(tbox) {
						sampleFlags := binary.BigEndian.Uint32(tbox[off : off+4])
						// ISO 14496-12: bit 16 (0x00010000) is sample_is_non_sync_sample
						isKeyframe = (sampleFlags & 0x00010000) == 0
					}
				} else if ttp == "tfdt" && len(tbox) >= 16 {
					ver := tbox[8]
					if ver == 1 && len(tbox) >= 20 {
						tfdt = binary.BigEndian.Uint64(tbox[12:20])
						hasTFDT = true
					} else if ver == 0 {
						tfdt = uint64(binary.BigEndian.Uint32(tbox[12:16]))
						hasTFDT = true
					}
				}
				tpos += tsz
			}
		}
		pos += sz
	}
	return trackID, tfdt, defaultDur, isKeyframe, hasTFDT
}

func patchMoof(moof []byte, seqNum uint32, newTFDT uint64) {
	pos := 8
	for pos+8 <= len(moof) {
		sz := int(binary.BigEndian.Uint32(moof[pos : pos+4]))
		tp := string(moof[pos+4 : pos+8])
		if sz < 8 || pos+sz > len(moof) {
			break
		}
		if tp == "mfhd" && sz >= 16 {
			binary.BigEndian.PutUint32(moof[pos+12:pos+16], seqNum)
		} else if tp == "traf" {
			tpos := pos + 8
			tend := pos + sz
			for tpos+8 <= tend {
				tsz := int(binary.BigEndian.Uint32(moof[tpos : tpos+4]))
				ttp := string(moof[tpos+4 : tpos+8])
				if tsz < 8 || tpos+tsz > tend {
					break
				}
				if ttp == "tfdt" {
					ver := moof[tpos+8]
					if ver == 1 && tsz >= 20 {
						binary.BigEndian.PutUint64(moof[tpos+12:tpos+20], newTFDT)
					} else if ver == 0 && tsz >= 16 {
						binary.BigEndian.PutUint32(moof[tpos+12:tpos+16], uint32(newTFDT))
					}
				}
				tpos += tsz
			}
		}
		pos += sz
	}
}
