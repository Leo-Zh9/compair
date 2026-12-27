// Experimental per-solid source measurements for occt-import-js 0.0.23.
// This is deliberately not a Hausdorff/equivalence certificate.
#pragma once

#include <emscripten/val.h>
#include <Bnd_Box.hxx>
#include <BRepBndLib.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRep_Tool.hxx>
#include <Standard_Failure.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS_Shape.hxx>
#include <TopAbs_ShapeEnum.hxx>
#include <gp_Pnt.hxx>
#include <algorithm>
#include <cmath>
#include <initializer_list>
#include <string>

static emscripten::val BoundsStatus (const char* status)
{
    auto out = emscripten::val::object ();
    out.set ("status", std::string (status));
    return out;
}

static emscripten::val SourceBounds (const TopoDS_Shape* shape, int& remaining)
{
    if (shape == nullptr || shape->IsNull () || shape->ShapeType () != TopAbs_SOLID) {
        return BoundsStatus ("unsupported");
    }

    // Count topology before running expensive kernel operations. This bounds
    // work across the import, not elapsed kernel time; callers still need a
    // terminating worker and an overall memory/time budget.
    try {
        int occurrences = 0;
        for (auto kind : {TopAbs_FACE, TopAbs_EDGE, TopAbs_VERTEX}) {
            for (TopExp_Explorer ex (*shape, kind); ex.More (); ex.Next ()) {
                if (remaining <= 0 || occurrences >= 20000) {
                    remaining = 0;
                    return BoundsStatus ("budget");
                }
                --remaining;
                ++occurrences;
            }
        }
        if (occurrences == 0 || !BRepCheck_Analyzer (*shape).IsValid ()) {
            return BoundsStatus ("invalid");
        }

        Bnd_Box box;
        BRepBndLib::AddOptimal (*shape, box, false, false); // Ignore triangulation.
        if (box.IsVoid () || box.IsOpen ()) {
            return BoundsStatus ("unbounded");
        }
        const gp_Pnt lo = box.CornerMin (), hi = box.CornerMax ();
        const double bounds[] = {lo.X (), lo.Y (), lo.Z (), hi.X (), hi.Y (), hi.Z ()};
        auto coordinates = emscripten::val::array ();
        for (int i = 0; i < 6; ++i) {
            if (!std::isfinite (bounds[i]) || (i < 3 && bounds[i] > bounds[i + 3])) {
                return BoundsStatus ("unbounded");
            }
            coordinates.set (i, bounds[i]);
        }
        double maxTolerance = 0;
        for (auto kind : {TopAbs_FACE, TopAbs_EDGE, TopAbs_VERTEX}) {
            const auto value = BRep_Tool::MaxTolerance (*shape, kind);
            if (!std::isfinite (value) || value < 0) {
                return BoundsStatus ("invalid");
            }
            maxTolerance = std::max (maxTolerance, value);
        }
        auto out = BoundsStatus ("measured");
        out.set ("bounds", coordinates);
        out.set ("maxEntityTolerance", maxTolerance);
        out.set ("topologyOccurrences", occurrences);
        return out;
    } catch (const Standard_Failure&) {
        return BoundsStatus ("kernel_error");
    }
}
